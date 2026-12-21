import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MODERATION_LOG_CHANNELS, ModerationAuditLogger, buildModerationEmbed,
  classifyModerationEntry, moderatorAuditReason,
} from '../src/services/moderation/moderationAuditLogger.js';

const human = '111111111111111111';
const bot = '222222222222222222';
const target = '333333333333333333';
const externalBot = '444444444444444444';
const at = Date.now();
let counter = 0n;
function audit(action, overrides = {}) {
  return {
    id: (((BigInt(at) - 1420070400000n) << 22n) + ++counter).toString(),
    action, createdTimestamp: at, executorId: human,
    targetId: target, executor: { id: human, bot: false }, reason: 'Spam',
    ...overrides,
  };
}
function field(embed, name) { return embed.fields.find(f => f.name === name)?.value; }
function mock(initial = null) {
  let stored = initial;
  let fail = false;
  let page = [];
  const sent = [];
  const channels = new Map(Object.values(MODERATION_LOG_CHANNELS).map(id => [id, {
    guildId: 'guild', isTextBased: () => true,
    async send(payload) {
      if (fail) throw new Error('Missing permission');
      sent.push({ id, payload });
    },
  }]));
  const guild = {
    id: 'guild', available: true,
    channels: { cache: channels, fetch: async id => channels.get(id) },
    client: { user: { id: bot }, db: {
      async get() { return stored ? structuredClone(stored) : null; },
      async set(key, data) { stored = structuredClone(data); },
    } },
    async fetchAuditLogs({ before, limit }) {
      return { entries: new Map(page.filter(e => !before || BigInt(e.id) < BigInt(before))
        .sort((a, b) => BigInt(a.id) > BigInt(b.id) ? -1 : 1).slice(0, limit).map(e => [e.id, e])) };
    },
  };
  return { guild, sent, setFail: value => { fail = value; }, setEntries: value => { page = value; } };
}
const logger = { error() {} };

test('routes ban, kick and actual timeout; disregards unrelated member updates and removals', () => {
  assert.equal(classifyModerationEntry(audit(22)).type, 'ban');
  assert.equal(classifyModerationEntry(audit(20)).type, 'kick');
  assert.equal(classifyModerationEntry(audit(24, { changes: [{ key: 'nick', new: 'new' }] })), null);
  assert.equal(classifyModerationEntry(audit(24, { changes: [{ key: 'communication_disabled_until', old: new Date(at + 60000).toISOString(), new: null }] })), null);
  assert.equal(classifyModerationEntry(audit(24, { changes: [{ key: 'communication_disabled_until', new: new Date(at + 60000).toISOString() }] })).type, 'timeout');
});

test('embed identifies a direct Discord moderator and shows duration and expiration', () => {
  const embed = buildModerationEmbed(audit(24, { changes: [{ key: 'communication_disabled_until', new: new Date(at + 600000).toISOString() }] }), bot);
  assert.match(field(embed, 'Moderator / executor'), new RegExp(human));
  assert.equal(field(embed, 'Reason'), 'Spam');
  assert.equal(field(embed, 'Duration'), '10m');
  assert.match(field(embed, 'Timeout ends'), /<t:/);
});

test('TigerBot records actual moderator, but never trusts another bot marker', () => {
  const reason = moderatorAuditReason(human, 'Bad behavior');
  const own = buildModerationEmbed(audit(22, { executorId: bot, executor: { id: bot, bot: true }, reason }), bot);
  assert.match(field(own, 'Moderator / executor'), new RegExp(human));
  assert.equal(field(own, 'Reason'), 'Bad behavior');
  const other = buildModerationEmbed(audit(20, { executorId: externalBot, executor: { id: externalBot, bot: true }, reason }), bot);
  assert.match(field(other, 'Moderator / executor'), new RegExp(externalBot));
  assert.equal(field(other, 'Source'), undefined);
  assert.match(field(other, 'Moderator / executor'), /moderator unverified/);
  assert.equal(field(own, 'Source'), undefined);
  assert.equal(field(other, 'Reason'), reason);
  assert.ok(moderatorAuditReason(human, 'X'.repeat(1000)).length <= 512);
});

test('gateway entries route to designated channels without duplicates, including after restart', async () => {
  const m = mock();
  const first = new ModerationAuditLogger(logger, at - 1000);
  const ban = audit(22), kick = audit(20), timeout = audit(24, { changes: [{ key: 'communication_disabled_until', new: new Date(at + 60000).toISOString() }] });
  await Promise.all([first.handleEntry(ban, m.guild), first.handleEntry(ban, m.guild), first.handleEntry(kick, m.guild), first.handleEntry(timeout, m.guild)]);
  assert.deepEqual(m.sent.map(s => s.id), Object.values(MODERATION_LOG_CHANNELS));
  assert.deepEqual(m.sent[0].payload.allowedMentions, { parse: [] });
  const restarted = new ModerationAuditLogger(logger, at + 1000);
  m.setEntries([ban, kick, timeout]);
  await restarted.reconcile(m.guild);
  assert.equal(m.sent.length, 3);
});

test('retry failed deliveries and catch up missed entries without replaying old history', async () => {
  const m = mock();
  const loggerService = new ModerationAuditLogger(logger, at - 1000);
  const recent = audit(20);
  const old = audit(22, { createdTimestamp: at - 60000 });
  m.setEntries([recent, old]);
  m.setFail(true);
  await assert.rejects(loggerService.handleEntry(recent, m.guild));
  await loggerService.reconcile(m.guild);
  assert.equal(m.sent.length, 0);
  m.setFail(false);
  await loggerService.reconcile(m.guild);
  assert.equal(m.sent.length, 1);
  assert.equal(m.sent[0].id, MODERATION_LOG_CHANNELS.kick);
  await loggerService.reconcile(m.guild);
  assert.equal(m.sent.length, 1);
});

test('do not log from another server', async () => {
  const m = mock();
  m.guild.channels.cache.clear();
  await new ModerationAuditLogger(logger, at - 1000).handleEntry(audit(22), m.guild);
  assert.equal(m.sent.length, 0);
});

test('reconciliation paginates across more than 100 audit entries', async () => {
  const m = mock();
  m.setEntries(Array.from({ length: 105 }, () => audit(20)));
  await new ModerationAuditLogger(logger, at - 1000).reconcile(m.guild);
  assert.equal(m.sent.length, 105);
});

test('dedicated ban, kick and timeout panels omit Source and keep concise duration and audit identifiers', () => {
  const entries = [audit(22), audit(20), audit(24, { changes: [{ key: 'communication_disabled_until', new: new Date(at + 60000).toISOString() }] })];
  const embeds = entries.map(entry => buildModerationEmbed(entry, bot));
  assert.deepEqual(embeds.map(embed => field(embed, 'Duration')), ['Until unbanned', 'Immediate', '1m']);
  for (const embed of embeds) {
    assert.equal(field(embed, 'Source'), undefined);
    assert.ok(field(embed, 'User'));
    assert.ok(field(embed, 'Moderator / executor'));
    assert.ok(field(embed, 'Reason'));
    assert.ok(field(embed, 'Action time'));
    assert.match(embed.footer.text, /Audit ID:/);
  }
});
