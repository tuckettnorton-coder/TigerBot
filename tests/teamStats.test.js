import test from 'node:test';
import assert from 'node:assert/strict';
import { TeamStats, chats, roles, teamsOf, summarize } from '../src/services/teamStats.js';
import { openStats, navigate, deduct, requestReset } from '../src/services/teamStatsPanel.js';
import { moderatorAuditReason, ModerationAuditLogger, MODERATION_LOG_CHANNELS } from '../src/services/moderation/moderationAuditLogger.js';
import { TICKET_LIFECYCLE_LOG_CHANNEL_ID, ticketLifecycleLogger } from '../src/services/tickets/ticketLifecycleLogger.js';

const a = '111111111111111111', b = '222222222222222222', owner = '333333333333333333';
function member(id, ...teams) {
  return { id, displayName: 'User ' + id, user: { id }, roles: { cache: new Set(teams.map(t => roles[t][0])) } };
}
function setup() {
  const data = new Map();
  const stats = new TeamStats();
  const db = { get: key => structuredClone(data.get(key)), set(key, val) { data.set(key, structuredClone(val)); return true; } };
  const cache = new Map([member(a,'staff','builder'), member(b,'staff'), member(owner,'builder')].map(m => [m.id, m]));
  const client = { user: { id: '888888888888888888' }, teamStats: stats, db };
  const guild = { id: 'guild', client, members: { cache }, channels: { cache: new Map() } };
  const book = stats.book(guild);
  const message = (user, channelId, type = 'support', id = '1') => stats.message({
    guild, id, channelId, content: 'hello team ' + id, createdTimestamp: Date.now(), author: { id: user }, member: cache.get(user),
    channel: { id: channelId, type: 0, name: 'renamed-1234', topic: 'Ticket owner: ' + owner + ' | Ticket service: ' + type },
  });
  return { guild, stats, book, message, cache, client };
}

test('first eligible responder, isolated ticket types, no duplicate credit after restart', async () => {
  const { guild, book, stats, message } = setup();
  await message(owner, 'x', 'building_services');
  await message(b, 'x', 'building_services');
  await message(a, 'x', 'building_services');
  await Promise.all([message(b, 'y'), message(a, 'y')]);
  await message(a, 'z', 'digging_services');
  const meta = { typeId: 'building_services', ticketId: 'x', ownerId: owner };
  guild.channels.cache.set(TICKET_LIFECYCLE_LOG_CHANNEL_ID, { guildId: guild.id, isTextBased: () => true, send: async () => {} });
  await ticketLifecycleLogger.renamed({ guild }, meta, a, 'old', 'new');
  await ticketLifecycleLogger.renamed({ guild }, meta, a, 'new', 'another');
  await stats.record(guild, a, 'request', 'x', meta);
  await stats.record(guild, a, 'request', 'x', meta);
  await ticketLifecycleLogger.closed({ guild, name: 'another' }, meta, a, 'closed');
  const restart = new TeamStats();
  await restart.record(guild, b, 'first', 'y', { typeId: 'support' });
  const staff = (await restart.book(guild).report('staff')).users;
  assert.equal(staff.get(b).score, 1);
  assert.equal(staff.get(a).score, 1);
  const builders = (await book.report('builder')).users;
  assert.equal(builders.size, 1);
  assert.deepEqual(builders.get(a).counts, { first: 1, rename: 1, request: 1 });
});

test('chat thresholds, absence, adjustments, archived peaks and team resets', async () => {
  const { message, book, stats, guild } = setup();
  for (let j = 0; j < 100; j++) await message(a, chats[j % 2], '', String(j));
  await message(a, chats[1], '', '99');
  await stats.record(guild, a, 'absence', 'one');
  for (const team of ['staff','builder']) {
    const u = (await book.report(team)).users.get(a);
    assert.equal(u.score, 1);
    assert.equal(u.counts.absence, 1);
    assert.equal(u.counts[chats[1]], 50);
  }
  const op = { teams: ['staff'], user: a, amount: 1, kind: 'deduct' };
  assert.deepEqual(await Promise.all(['1a','2a'].map(id => book.adjust({ ...op, id }))), [true,false]);
  await book.adjust({ kind: 'reset', teams: ['staff'], id: 'reset' });
  const u = (await book.report('staff')).users.get(a);
  assert.equal(u.score, 0);
  assert.equal(u.peak, 1);
  assert.equal(u.removed, 1);
  assert.deepEqual(u.counts, {});
  assert.equal((await book.report('builder')).users.get(a).score, 1);
});

test('voice checkpoints, date boundaries, one point per eight hours and no offline time', async () => {
  const { book, guild } = setup();
  const now = Date.now();
  await book.voice(a, ['staff'], now - 90000000);
  await book.voice(a, ['staff'], now - 1000);
  await book.voice(a, [], now);
  const restored = new TeamStats().book(guild);
  assert.equal((await restored.report('staff')).users.get(a).voice, 90000000);
  const u = summarize(book.events, 'staff', 1, now).users.get(a);
  assert.equal(u.voice, 86400000);
  assert.equal(u.score, 3);
  await book.voice(a, ['staff'], now + 100);
  await book.voice(a, ['staff'], now + 200);
  await book.run(() => book.append({ kind: 'reset', at: now + 250, teams: ['staff'] }));
  await book.voice(a, [], now + 500);
  assert.equal(summarize(book.events, 'staff', 0, now + 500).users.get(a).voice, 250);
});

test('real audit attribution credits a bot-issued ban once and only on staff', async () => {
  const { guild, client, book } = setup();
  guild.channels.cache.set(MODERATION_LOG_CHANNELS.ban, { guildId: guild.id, isTextBased: () => true, send: async () => {} });
  const entry = { id: '123456789123456789', action: 22, targetId: owner, executorId: client.user.id,
    createdTimestamp: Date.now(), reason: moderatorAuditReason(a, 'spam') };
  const logger = new ModerationAuditLogger();
  for (let j = 0; j < 2; j++) await logger.deliver(guild, { startAt: 0, checkedAt: 0, seen: [] }, entry);
  assert.equal((await book.report('staff')).users.get(a).score, 1);
  assert.equal((await book.report('builder')).users.size, 0);
});

test('ephemeral ranking, pagination, owner-bound controls, admin checks and confirmation', async () => {
  const { guild, client, cache, stats, book } = setup();
  for (let n = 0; n < 12; n++) cache.set(String(n), member(String(n), 'staff'));
  await stats.record(guild, b, 'warn', 'warn1');
  let payload;
  const i = { guild, client, user: { id: a }, member: cache.get(a), memberPermissions: { has: () => false },
    options: { getBoolean: () => false }, reply: v => payload = v, editReply: v => payload = v,
    deferReply: v => assert.equal(v.flags, 64), deferUpdate() {} };
  await openStats(i, 'staff');
  assert.equal(payload.components[1].components[0].options[0].value, b);
  const click = { ...i, customId: payload.components[1].components[0].custom_id, values: [b] };
  await navigate({ ...click, user: { id: b } });
  assert.equal(payload.flags, 64);
  await navigate(click);
  assert.match(payload.embeds[0].fields[1].value, /Warnings  \*\*1/);
  await navigate({ ...i, customId: payload.components[2].components[0].custom_id });
  await navigate({ ...i, customId: payload.components[2].components[1].custom_id });
  assert.equal(payload.components[1].components[0].options.length, 4);
  await deduct(i);
  assert.equal(payload.flags, 64);
  i.options = { getString: () => 'staff', getUser: () => null };
  await requestReset(i);
  assert.match(payload.content, /administrators/);
  i.memberPermissions.has = () => true;
  await requestReset(i);
  assert.equal((await book.report('staff')).users.get(b).score, 1);
  await navigate({ ...i, customId: payload.components[0].components[0].custom_id });
  assert.equal((await book.report('staff')).users.get(b).score, 0);
});

test('full journal page survives rotation and restart including deduplication and time filters', async () => {
  const { book, guild, client } = setup();
  const now = Date.now();
  const rows = Array.from({ length: 1000 }, (_, j) => ({
    user: a, teams: ['staff'], at: now - 90000000, kind: 'message', channel: chats[0], id: String(j),
  }));
  client.db.set(book.key, { page: 0, rows });
  await book.run(() => book.append({ user: a, teams: ['staff'], at: now, kind: 'kick', id: 'kick:123' }));
  const restored = new TeamStats().book(guild);
  assert.equal(await restored.run(() => restored.append(rows[0])), false);
  const u = (await restored.report('staff', 1)).users.get(a);
  assert.equal(u.net, 1);
  assert.equal(u.score, 11);
  assert.equal(u.peak, 11);
  assert.deepEqual(u.counts, { kick: 1 });
});

test('only two-word messages qualify, repeated text is ignored across channels', async () => {
  const { stats, book, guild, cache } = setup();
  let n = 0;
  for (const content of ['wow', 'hello 🎉', '<@123> <:foo:123>', 'https://example.com test',
    '123 456', 'hello there!', 'hello   THERE', 'good morning']) {
    await stats.message({ content, guild, member: cache.get(a), author: { id: a },
      channelId: chats[n % 2], id: String(++n), createdTimestamp: Date.now() });
  }
  assert.equal((await book.report('staff')).users.get(a).counts.message, 2);
  assert.equal((await book.report('builder')).users.get(a).counts.message, 2);
});

test('voice credit adds across sessions, excludes old unmarked time and clips to team resets', () => {
  const h = 3600000, teams = ['staff','builder'];
  const voice = (x, y) => ({ start: x*h, at: y*h, scored: true, user: a, kind: 'voice', teams });
  const events = [{ ...voice(0, 60), scored: false }, voice(60, 72), voice(73, 85),
    { kind: 'reset', teams: ['staff'], at: 90*h }, voice(88, 113)];
  const u = summarize(events, 'staff', 0, 113*h).users.get(a);
  assert.equal(u.score, 2);
  assert.equal(u.voice, 23*h);
  const v = summarize(events, 'builder', 1, 113*h).users.get(a);
  assert.equal(v.score, 6);
  assert.equal(v.net, 3);
  assert.equal(v.counts.voicePoints, 3);
});

test('AFK channel stops voice sessions on moves, role updates and startup', async () => {
  const { EventEmitter } = await import('node:events');
  const { stats, book, guild, cache } = setup();
  const client = new EventEmitter();
  const state = { guild, member: cache.get(a), id: a, channelId: '1583202572586590420' };
  guild.voiceStates = { cache: new Map([[a, state]]) };
  client.guilds = { cache: new Map([[guild.id, guild]]) };
  stats.install(client);
  client.emit('clientReady');
  await book.queue;
  assert.equal(book.live.size, 0);
  const active = { ...state, channelId: 'normal' };
  client.emit('voiceStateUpdate', state, active);
  await book.queue;
  assert.equal(book.live.size, 1);
  client.emit('voiceStateUpdate', active, state);
  client.emit('guildMemberUpdate', null, { ...state.member, guild, voice: state });
  await book.queue;
  assert.equal(book.live.size, 0);
  await stats.stop();
});

test('cross-team views update automatically while scores survive role loss, regrant and restart', async () => {
  const { EventEmitter } = await import('node:events');
  const { updateRosters } = await import('../src/services/teamStatsPanel.js');
  const { stats, guild, book, cache, client } = setup();
  const events = new EventEmitter();
  const pending = [];
  stats.install(events, (...args) => {
    const job = updateRosters(...args);
    pending.push(job);
    return job;
  });
  await stats.record(guild, a, 'warn', 'one');
  await stats.record(guild, a, 'warn', 'two');
  await book.adjust({ kind: 'deduct', user: a, teams: ['staff'], id: 'test', amount: 1 });
  const panels = {};
  const viewer = (user, id) => ({
    user: { id: user }, member: cache.get(user), client, guild,
    memberPermissions: { has: () => false }, options: { getBoolean: () => false },
    deferReply: async () => {}, deferUpdate: async () => {}, deleteReply: async () => { delete panels[id]; },
    editReply: async value => { panels[id] = value; return { id }; },
  });
  const staffPanel = viewer(owner, 'panel-staff'), buildPanel = viewer(b, 'panel-builder');
  await openStats(staffPanel, 'staff');
  await openStats(buildPanel, 'builder');
  const visible = id => panels[id].components.some(row => row.components[0].options?.some(o => o.value === a));
  assert.ok(visible('panel-staff') && visible('panel-builder'));
  const change = async (...teams) => {
    const old = cache.get(a);
    const next = { ...member(a, ...teams), guild, voice: { channelId: 'vc' } };
    cache.set(a, next);
    events.emit('guildMemberUpdate', old, next);
    await Promise.all(pending);
    await book.queue;
  };
  await change('builder');
  assert.equal(visible('panel-staff'), false);
  assert.equal(visible('panel-builder'), true);
  assert.deepEqual(book.live.get(a).teams, ['builder']);
  await stats.record(guild, a, 'warn', 'absent');
  await change();
  assert.equal(visible('panel-builder'), false);
  assert.equal(book.live.has(a), false);
  await change('staff', 'builder');
  assert.ok(visible('panel-staff') && visible('panel-builder'));
  assert.deepEqual(book.live.get(a).teams, ['staff','builder']);
  const saved = (await new TeamStats().book(guild).report('staff')).users.get(a);
  assert.equal(saved.score, 1);
  assert.equal(saved.removed, 1);
  assert.equal(saved.peak, 2);
  assert.equal(saved.counts.warn, 2);
  for (const [id, i] of [['panel-staff', staffPanel], ['panel-builder', buildPanel]]) {
    await navigate({ ...i, message: { id }, customId: panels[id].components.at(-1).components.at(-1).custom_id });
  }
  await stats.stop();
});

test('both teams earn one point at exactly eight cumulative voice hours', () => {
  const hour = 3600000;
  const teams = ['staff', 'builder'];
  const voice = (start, at) => ({ start, at, teams, user: a, kind: 'voice', scored: true });
  const events = [voice(0, 2 * hour), voice(4 * hour, 18 * hour)];
  for (const team of teams) {
    const points = now => summarize(events, team, 0, now).users.get(a).score;
    assert.equal(points(10 * hour - 1), 0);
    assert.equal(points(10 * hour), 1);
    assert.equal(points(18 * hour), 2);
  }
});

test('personal resets verify current membership twice and isolate the selected team after restart', async () => {
  const { guild, client, cache, book } = setup();
  guild.members.fetch = async ({ user }) => cache.get(user);
  for (const user of [a, b]) {
    await book.run(() => book.append({ user, teams: teamsFor(user), kind: 'first', at: Date.now() }));
  }
  function teamsFor(user) { return user === a ? ['staff', 'builder'] : ['staff']; }
  let payload;
  const i = { id: '123', guild, client, user: { id: owner }, memberPermissions: { has: () => true },
    options: { getString: () => 'staff', getUser: () => ({ id: a }) },
    deferReply() {}, deferUpdate() {}, editReply: v => payload = v };
  await requestReset(i);
  const customId = payload.components[0].components[0].custom_id;
  cache.get(a).roles.cache.delete(roles.staff[0]);
  await navigate({ ...i, customId });
  assert.match(payload.content, /isn't on the Staff Team/);
  await requestReset(i);
  assert.match(payload.content, /isn't on the Staff Team/);
  assert.equal((await book.report('staff')).users.get(a).score, 1);
  cache.get(a).roles.cache.add(roles.staff[0]);
  await requestReset(i);
  await navigate({ ...i, customId });
  const restored = new TeamStats().book(guild);
  const staff = await restored.report('staff');
  assert.equal(staff.users.get(a).score, 0);
  assert.equal(staff.users.get(a).peak, 1);
  assert.equal(staff.users.get(b).score, 1);
  assert.equal((await restored.report('builder')).users.get(a).score, 1);
});

test('personal reset clips only that member’s overlapping voice session', () => {
  const h = 3600000, teams = ['staff'];
  const events = [{ kind: 'reset', user: a, at: 4*h, teams },
    ...[a,b].map(user => ({ kind: 'voice', user, teams, start: 0, at: 9*h, scored: true }))];
  const { users } = summarize(events, 'staff', 0, 9*h);
  assert.equal(users.get(a).voice, 5*h);
  assert.equal(users.get(a).score, 0);
  assert.equal(users.get(b).score, 1);
});

test('each qualifying rank works alone, multiple ranks count once and ping roles alone do not count', async () => {
  const { guild, cache, stats, book } = setup();
  assert.equal(new Set(roles.staff).size, 12);
  assert.equal(new Set(roles.builder).size, 5);
  const m = cache.get(a);
  for (const [team, ids] of Object.entries(roles)) {
    for (const id of ids) {
      m.roles.cache = new Set([id]);
      assert.deepEqual(teamsOf(m), [team]);
      let result;
      await openStats({ guild, client: guild.client, user: m.user, member: m, id,
        deferReply() {}, editReply(v) { result = v; } }, team);
      assert.ok(result.embeds.length);
    }
  }
  m.roles.cache = new Set(['1513634231480483991', '1584402962455724052']);
  assert.deepEqual(teamsOf(m), []);
  m.roles.cache = new Set([...roles.staff, ...roles.builder]);
  assert.deepEqual(teamsOf(m), ['staff', 'builder']);
  await stats.record(guild, a, 'warn', 'w1');
  await stats.record(guild, a, 'first', 'build1', { typeId: 'building_services' });
  for (const team of ['staff','builder']) assert.equal((await book.report(team)).users.get(a).score, 1);
});
