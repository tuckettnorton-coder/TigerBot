import { PermissionFlagsBits } from 'discord.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SponsorService, SponsorInputError, SPONSOR_LOG_CHANNEL_ID, SPONSOR_TIERS,
  parseSponsorAmount, getSponsorSummary, buildSponsorEmbed, applySponsorTransaction,
} from '../src/services/sponsorService.js';

const userId = '123456789012345678';
const staffId = '234567890123456789';
const anotherId = '345678901234567890';
const unrelated = '456789012345678901';
const role = index => SPONSOR_TIERS[index].roleId;
const logger = { error() {}, warn() {} };

function empty() { return { balances: {}, transactions: [], pendingRoles: {} }; }
function tx(id, type, amount, user = userId) {
  return { id, type, userId: user, actorId: staffId, amount: parseSponsorAmount(amount), timestamp: Date.now() };
}
function mock() {
  const storage = new Map(), sent = [], actions = [];
  let denyLog = false, denyRoles = false, denyStorage = false, absent = false;
  const guild = {
    id: 'test-guild', ownerId: staffId, available: true,
    client: { db: {
      async get(key) { return storage.has(key) ? structuredClone(storage.get(key)) : null; },
      async set(key, value) {
        if (denyStorage) throw new Error('Storage offline');
        storage.set(key, structuredClone(value)); return true;
      },
    } },
    channels: { cache: new Map(), async fetch(id) { return this.cache.get(id); } },
    roles: { cache: new Map(SPONSOR_TIERS.map(tier => [tier.roleId, { id: tier.roleId, editable: true }])), async fetch(id) { return this.cache.get(id); } },
    members: { cache: new Map(), async fetch(options) {
      if (!options) return this.cache;
      const { user } = options;
      if (absent || !this.cache.has(user)) throw Object.assign(new Error('Unknown member'), { code: 10007 });
      return this.cache.get(user);
    } },
  };
  const member = { id: userId, guild, roles: {
    cache: new Map([[unrelated, { id: unrelated }]]),
    async add(id) {
      if (denyRoles) throw new Error('No Manage Roles permission');
      actions.push(['add', id]); this.cache.set(id, { id });
    },
    async remove(id) {
      if (denyRoles) throw new Error('No Manage Roles permission');
      actions.push(['remove', id]); this.cache.delete(id);
    },
  } };
  guild.members.cache.set(userId, member);
  guild.channels.cache.set(SPONSOR_LOG_CHANNEL_ID, {
    guildId: guild.id, isTextBased: () => true,
    async send(payload) { if (denyLog) throw new Error('No Send Messages permission'); sent.push(payload); },
  });
  return { guild, member, sent, actions, storage,
    denyLog: value => { denyLog = value; },
    denyRoles: value => { denyRoles = value; },
    denyStorage: value => { denyStorage = value; },
    absent: value => { absent = value; if (value) guild.members.cache.delete(userId); else guild.members.cache.set(userId, member); },
  };
}

test('amount parsing supports K/M/B/T, uppercase, decimals and exact large balances', () => {
  assert.equal(parseSponsorAmount('500K'), 500_000n);
  assert.equal(parseSponsorAmount('25m'), 25_000_000n);
  assert.equal(parseSponsorAmount('1.5B'), 1_500_000_000n);
  assert.equal(parseSponsorAmount('1T'), 1_000_000_000_000n);
  assert.equal(parseSponsorAmount('1,000,000'), 1_000_000n);
  assert.equal(parseSponsorAmount('.5m'), 500_000n);
  assert.equal(parseSponsorAmount('9007199254740993'), 9_007_199_254_740_993n);
  for (const input of ['0', '-25m', 'NaN', '1e6', 'abc', '1,,0', '0.00001K', '']) {
    assert.throws(() => parseSponsorAmount(input), SponsorInputError);
  }
});

test('at exact thresholds only the highest eligible tier is earned', () => {
  for (const [amount, expected] of [
    ['24M', null], ['25M', role(0)], ['100M', role(0)], ['100.5M', role(0)],
    ['101M', role(1)], ['750M', role(1)], ['750.5M', role(1)], ['751M', role(2)],
    ['3B', role(2)], ['3.05B', role(2)], ['3.1B', role(3)], ['1T', role(3)], ['2T', role(3)],
  ]) {
    assert.equal(getSponsorSummary({ [userId]: parseSponsorAmount(amount).toString() }, userId).tierId, expected);
  }
});

test('new price bands promote and demote at the exact new minimums', async () => {
  const m = mock();
  const service = new SponsorService(logger);
  let result = await service.change(m.guild, tx('1', 'add', '25M'));
  assert.equal(result.after, '25000000');
  assert.ok(m.member.roles.cache.has(role(0)));
  assert.equal(result.progress, 0);
  result = await service.change(m.guild, tx('2', 'add', '726M'));
  assert.equal(result.after, '751000000');
  assert.ok(m.member.roles.cache.has(role(2)));
  assert.ok(!m.member.roles.cache.has(role(0)));
  result = await service.change(m.guild, tx('3', 'remove', '650M'));
  assert.equal(result.after, '101000000');
  assert.ok(m.member.roles.cache.has(role(1)));
  assert.ok(!m.member.roles.cache.has(role(2)));
  await service.change(m.guild, tx('4', 'remove', '77M'));
  assert.ok(SPONSOR_TIERS.every(tier => !m.member.roles.cache.has(tier.roleId)));
  assert.ok(m.member.roles.cache.has(unrelated));
  assert.equal(m.sent.length, 4);
  assert.equal(m.sent[0].embeds[0].color, 0xffbf00);
  assert.equal(m.sent[2].embeds[0].color, 0xed4245);
  assert.match(m.sent[2].embeds[0].title, /Removed/);
  assert.deepEqual(m.sent[0].allowedMentions, { parse: [] });
});

test('rank and progress use all positive cumulative balances and stable tie rankings', () => {
  const state = empty();
  applySponsorTransaction(state, tx('1', 'add', '210.6M'));
  applySponsorTransaction(state, tx('2', 'add', '1B', anotherId));
  const summary = getSponsorSummary(state.balances, userId);
  assert.equal(summary.rank, 2);
  assert.equal(summary.sponsorCount, 2);
  assert.equal(summary.remaining, '540400000');
  assert.equal(summary.progress, 16);
  applySponsorTransaction(state, tx('3', 'remove', '1B', anotherId));
  assert.equal(getSponsorSummary(state.balances, userId).sponsorCount, 1);
});

test('removal cannot make a balance negative and rejected transactions do not log', async () => {
  const m = mock(), service = new SponsorService(logger);
  await service.change(m.guild, tx('1', 'add', '25M'));
  await assert.rejects(service.change(m.guild, tx('2', 'remove', '26M')), SponsorInputError);
  assert.equal((await service.state(m.guild)).balances[userId], '25000000');
  assert.equal(m.sent.length, 1);
});

test('ledger serializes concurrent changes and duplicate interaction IDs apply only once', async () => {
  const m = mock(), service = new SponsorService(logger);
  await Promise.all([
    service.change(m.guild, tx('1', 'add', '25M')),
    service.change(m.guild, tx('2', 'add', '75M')),
    service.change(m.guild, tx('2', 'add', '75M')),
  ]);
  const state = await service.state(m.guild);
  assert.equal(state.balances[userId], '100000000');
  assert.equal(state.transactions.length, 2);
  assert.equal(m.sent.length, 2);
});

test('both balance and unsent log persist through a bot restart', async () => {
  const m = mock(), service = new SponsorService(logger);
  m.denyLog(true);
  const result = await service.change(m.guild, tx('1', 'add', '1T'));
  assert.equal(result.logSent, false);
  assert.equal(m.sent.length, 0);
  const restarted = new SponsorService(logger);
  assert.equal((await restarted.state(m.guild)).balances[userId], '1000000000000');
  m.denyLog(false);
  await restarted.reconcile(m.guild, true);
  assert.equal(m.sent.length, 1);
  await restarted.reconcile(m.guild);
  assert.equal(m.sent.length, 1);
});

test('failed role assignments are retried and absence is reconciled on rejoin', async () => {
  const m = mock(), service = new SponsorService(logger);
  m.denyRoles(true);
  let result = await service.change(m.guild, tx('1', 'add', '101M'));
  assert.match(result.roleStatus, /Pending/);
  assert.equal(result.after, '101000000');
  m.denyRoles(false);
  await service.reconcile(m.guild);
  assert.ok(m.member.roles.cache.has(role(1)));
  m.absent(true);
  result = await service.change(m.guild, tx('2', 'add', '650M'));
  assert.match(result.roleStatus, /rejoin/);
  m.absent(false);
  await service.onMemberJoin(m.member);
  assert.ok(m.member.roles.cache.has(role(2)));
  assert.ok(!m.member.roles.cache.has(role(1)));
});

test('storage failure never grants a role or posts a false success log', async () => {
  const m = mock(), service = new SponsorService(logger);
  m.denyStorage(true);
  await assert.rejects(service.change(m.guild, tx('1', 'add', '25M')));
  assert.equal(m.actions.length, 0);
  assert.equal(m.sent.length, 0);
});

test('sponsor panels include amount, prior total, rank, moderator, progress and role transition', () => {
  const state = empty();
  applySponsorTransaction(state, tx('1', 'add', '25M'));
  const op = applySponsorTransaction(state, tx('2', 'add', '75M'));
  const embed = buildSponsorEmbed(op);
  assert.match(embed.title, /Sponsor Info:/);
  assert.match(embed.description, /Total Sponsored: \$100,000,000/);
  assert.match(embed.description, /Previous Total:.*25,000,000/);
  assert.match(embed.description, /Added.*75,000,000/);
  assert.match(embed.description, new RegExp(staffId));
  assert.match(embed.description, new RegExp('Current Tier:.*' + role(0)));
  assert.match(embed.description, new RegExp('Next Tier:.*' + role(1)));
  assert.match(embed.description, /Rank:.*#1 of 1/);
  assert.ok(!embed.fields);
});

test('a strict database read error cannot reset existing balances', async () => {
  const m = mock(), service = new SponsorService(logger);
  await service.change(m.guild, tx('1', 'add', '75M'));
  m.guild.client.db.getDurable = async () => { throw new Error('Temporary database read failure'); };
  await assert.rejects(service.change(m.guild, tx('2', 'add', '25M')));
  delete m.guild.client.db.getDurable;
  assert.equal((await service.state(m.guild)).balances[userId], '75000000');
  assert.equal(m.sent.length, 1);
});

test('reconciliation replaces old tier with new tier and preserves saved balance', async () => {
  const m = mock(), service = new SponsorService(logger);
  await service.change(m.guild, tx('1', 'add', '100M'));
  m.member.roles.cache.delete(role(0));
  m.member.roles.cache.set(role(2), { id: role(2) });
  await service.reconcile(m.guild, true);
  assert.equal((await service.state(m.guild)).balances[userId], '100000000');
  assert.ok(m.member.roles.cache.has(role(0)));
  assert.ok(!m.member.roles.cache.has(role(2)));
});

test('owner reset requires exact confirmation; clears all four sponsor roles while retaining audit history', async () => {
  const m = mock(), service = new SponsorService(logger);
  await service.change(m.guild, tx('add', 'add', '751M'));
  const outsider = { ...m.member, id: anotherId, roles: {
    cache: new Map([[role(3), { id: role(3) }], [unrelated, { id: unrelated }]]),
    async add(id) { this.cache.set(id, { id }); },
    async remove(id) { this.cache.delete(id); },
  } };
  m.guild.members.cache.set(anotherId, outsider);
  await assert.rejects(service.resetAll(m.guild, { id: 'reset', actorId: anotherId, confirmation: 'RESET ALL SPONSORS' }), SponsorInputError);
  await assert.rejects(service.resetAll(m.guild, { id: 'reset', actorId: staffId, confirmation: 'yes' }), SponsorInputError);
  assert.equal((await service.state(m.guild)).balances[userId], '751000000');
  const result = await service.resetAll(m.guild, { id: 'reset', actorId: staffId, confirmation: 'RESET ALL SPONSORS' });
  assert.equal(result.accountsReset, 1);
  assert.equal(result.roleHolders, 2);
  assert.equal(result.totalRemoved, '751000000');
  const state = await service.state(m.guild);
  assert.equal(state.balances[userId], '0');
  assert.equal(state.balances[anotherId], '0');
  assert.equal(state.transactions.length, 2);
  assert.equal(state.transactions[1].priorBalances[userId], '751000000');
  assert.ok(!m.member.roles.cache.has(role(2)));
  assert.ok(!outsider.roles.cache.has(role(3)));
  assert.ok(m.member.roles.cache.has(unrelated));
  assert.ok(outsider.roles.cache.has(unrelated));
  assert.match(m.sent[1].embeds[0].title, /Reset/);
});

test('an old queued log uses the new price bands and is displayed with a sponsor name', () => {
  const state = empty();
  const op = applySponsorTransaction(state, { ...tx('1', 'add', '100M'), sponsorName: 'ExampleSponsor' });
  const embed = buildSponsorEmbed({ ...op, tierId: role(2), nextTierId: role(3), progress: 20 });
  assert.equal(embed.title, '🏆 Sponsor Info: ExampleSponsor');
  assert.match(embed.description, new RegExp('Current Tier:.*' + role(0)));
  assert.match(embed.description, /\$1m more to reach/);
});

test('Discord-authorized sponsor changes need no Administrator bit and do not delegate reset', async () => {
  const { default: command } = await import('../src/commands/Community/sponsor.js');
  const { guild, sent } = mock();
  const execute = async (action, prefix = false) => {
    let result;
    await command.execute({
      guild, commandName: 'sponsor', id: action + String(prefix), user: { id: anotherId },
      memberPermissions: { has: () => false }, isChatInputCommand: () => !prefix, _isPrefixCommand: prefix,
      options: { getSubcommand: () => action, getUser: () => ({ id: userId, username: 'Member' }),
        getString: () => '25M', getMember: () => null },
      deferReply: async () => {}, editReply: async v => { result = v; }, reply: async v => { result = v; },
    });
    return result.content;
  };
  assert.match(await execute('add'), /recorded/);
  assert.match(await execute('remove'), /recorded/);
  assert.match(await execute('add', true), /administrators/);
  assert.match(await execute('reset'), /administrators/);
  assert.equal(sent.length, 2);
});

test('admin can reset sponsors only with exact confirmation', async () => {
  const m = mock(), service = new SponsorService(logger);
  await service.change(m.guild, tx('add', 'add', '751M'));
  m.member.permissions = { has: p => p === PermissionFlagsBits.Administrator };
  const request = { id: 'admin-reset', actorId: userId };
  await assert.rejects(service.resetAll(m.guild, { ...request, confirmation: 'yes' }), SponsorInputError);
  const result = await service.resetAll(m.guild, { ...request, confirmation: 'RESET ALL SPONSORS' });
  assert.equal(result.accountsReset, 1);
});
