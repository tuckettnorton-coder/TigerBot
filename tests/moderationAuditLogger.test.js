import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MODERATION_LOG_CHANNELS, ModerationAuditLogger, buildModerationEmbed,
  classifyModerationEntry, moderatorAuditReason,
} from '../src/services/moderation/moderationAuditLogger.js';
import { MAX_PROOF_BYTES, storeModerationProof, storeBanRequestAuditProof, loadModerationProof, ModerationProofError } from '../src/services/moderation/moderationProof.js';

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
  const stored = new Map(initial ? [['moderation_dedicated_audit_v1_guild', initial]] : []);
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
      async get(key) { return stored.has(key) ? structuredClone(stored.get(key)) : null; },
      async set(key, data) { stored.set(key, structuredClone(data)); return true; },
      async delete(key) { return stored.delete(key); },
    } },
    async fetchAuditLogs({ before, limit }) {
      return { entries: new Map(page.filter(e => !before || BigInt(e.id) < BigInt(before))
        .sort((a, b) => BigInt(a.id) > BigInt(b.id) ? -1 : 1).slice(0, limit).map(e => [e.id, e])) };
    },
  };
  return { guild, sent, stored, setFail: value => { fail = value; }, setEntries: value => { page = value; } };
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

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jT1sAAAAASUVORK5CYII=', 'base64');
const uploadedImage = { size: png.length, url: 'https://cdn.discordapp.com/attachments/123/456/screenshot.png' };
const fakeImageFetch = async () => new Response(png, { status: 200 });
const proofDetails = action => ({ action, targetId: target, moderatorId: human });
const ownAudit = (action, proofId, overrides = {}) => audit(action, {
  executorId: bot, executor: { id: bot, bot: true }, reason: moderatorAuditReason(human, 'Screenshot proof', proofId),
  ...overrides,
});

test('ban and kick upload their own proof in the existing audit panel; no proof metadata appears in the reason', async () => {
  const m = mock();
  const service = new ModerationAuditLogger(logger, at - 1000);
  for (const [kind, action] of [['ban', 22], ['kick', 20]]) {
    const id = await storeModerationProof(m.guild, proofDetails(kind), uploadedImage, fakeImageFetch);
    const entry = ownAudit(action, id);
    await service.handleEntry(entry, m.guild);
    await service.handleEntry(entry, m.guild);
    const { id: channelId, payload } = m.sent.at(-1);
    assert.equal(channelId, MODERATION_LOG_CHANNELS[kind]);
    assert.equal(payload.embeds[0].image.url, 'attachment://proof.png');
    assert.equal(payload.files[0].name, 'proof.png');
    assert.deepEqual(payload.files[0].attachment, png);
    assert.equal(field(payload.embeds[0], 'Reason'), 'Screenshot proof');
    assert.match(field(payload.embeds[0], 'Moderator / executor'), new RegExp(human));
    assert.equal(await loadModerationProof(m.guild, id, proofDetails(kind)), null);
  }
  assert.equal(m.sent.length, 2);
});

test('proof survives a failed log upload and restart; exact audit entry retries without a duplicate', async () => {
  const m = mock();
  const id = await storeModerationProof(m.guild, proofDetails('kick'), uploadedImage, fakeImageFetch);
  const entry = ownAudit(20, id);
  m.setFail(true);
  await assert.rejects(new ModerationAuditLogger(logger, at - 1000).handleEntry(entry, m.guild));
  assert.ok(await loadModerationProof(m.guild, id, proofDetails('kick')));
  m.setEntries([entry]);
  m.setFail(false);
  const restarted = new ModerationAuditLogger(logger, at + 1000);
  await restarted.reconcile(m.guild);
  await restarted.reconcile(m.guild);
  assert.equal(m.sent.length, 1);
  assert.deepEqual(m.sent[0].payload.files[0].attachment, png);
});

test('proof stays bound to its guild, target, staff member, action, and trusted bot executor', async () => {
  const m = mock();
  const id = await storeModerationProof(m.guild, proofDetails('ban'), uploadedImage, fakeImageFetch);
  const service = new ModerationAuditLogger(logger, at - 1000);
  assert.equal(await loadModerationProof({ ...m.guild, id: 'another-guild' }, id, proofDetails('ban')), null);
  assert.equal(await loadModerationProof(m.guild, id, { ...proofDetails('ban'), moderatorId: externalBot }), null);
  await service.handleEntry(ownAudit(22, id, { executorId: externalBot, executor: { id: externalBot, bot: true } }), m.guild);
  await service.handleEntry(ownAudit(20, id), m.guild);
  await service.handleEntry(ownAudit(22, id, { targetId: externalBot }), m.guild);
  assert.ok(m.sent.every(({ payload }) => !payload.files && !payload.embeds[0].image));
  assert.ok(await loadModerationProof(m.guild, id, proofDetails('ban')));
  await service.handleEntry(ownAudit(22, id), m.guild);
  assert.deepEqual(m.sent.at(-1).payload.files[0].attachment, png);
});

test('no proof keeps prior behavior; invalid, oversized or non-Discord uploads are rejected before punishment', async () => {
  const m = mock();
  assert.equal(await storeModerationProof(m.guild, proofDetails('ban'), null), null);
  await assert.rejects(storeModerationProof(m.guild, proofDetails('ban'), { ...uploadedImage, size: MAX_PROOF_BYTES + 1 }, fakeImageFetch), ModerationProofError);
  await assert.rejects(storeModerationProof(m.guild, proofDetails('ban'), { ...uploadedImage, url: 'https://example.com/proof.png' }, fakeImageFetch), ModerationProofError);
  await assert.rejects(storeModerationProof(m.guild, proofDetails('ban'), uploadedImage, async () => new Response('not an image')), ModerationProofError);
  assert.equal(m.stored.size, 0);
  await new ModerationAuditLogger(logger, at - 1000).handleEntry(ownAudit(22, null), m.guild);
  assert.equal(m.sent[0].payload.files, undefined);
  assert.equal(m.sent[0].payload.embeds[0].image, undefined);
  assert.equal(field(m.sent[0].payload.embeds[0], 'Reason'), 'Screenshot proof');
  assert.equal(field(m.sent[0].payload.embeds[0], 'Proof'), undefined);
  const limited = moderatorAuditReason(human, 'x'.repeat(600), 'a'.repeat(32));
  assert.ok(limited.length <= 512);
  assert.match(limited, /proof:a{32}/);
});

test('storage failure prevents the proof-bearing action from proceeding', async () => {
  const m = mock();
  m.guild.client.db.set = async () => false;
  await assert.rejects(storeModerationProof(m.guild, proofDetails('ban'), uploadedImage, fakeImageFetch), /Could not save the proof image/);
});

test('approved request video proof is a downloadable attachment in the regular ban log', async () => {
  const m = mock();
  const video = Buffer.from('video file example');
  const requestId = '987654321098765432';
  const id = await storeBanRequestAuditProof(m.guild, proofDetails('ban'), { name: 'proof-clip.mp4', data: video.toString('base64') });
  const service = new ModerationAuditLogger(logger, at - 1000);
  const reason = moderatorAuditReason(human, 'Inappropriate content', id, requestId);
  assert.match(reason, /request:987654321098765432/);
  const own = ownAudit(22, id, { reason });
  await service.handleEntry(own, m.guild);
  await service.handleEntry(own, m.guild);
  assert.equal(m.sent.length, 1);
  const { id: channelId, payload } = m.sent[0];
  assert.equal(channelId, MODERATION_LOG_CHANNELS.ban);
  assert.equal(payload.embeds[0].title, 'Member banned');
  assert.equal(field(payload.embeds[0], 'Reason'), 'Inappropriate content');
  assert.match(field(payload.embeds[0], 'Moderator / executor'), new RegExp(human));
  assert.equal(payload.embeds[0].image, undefined);
  assert.equal(payload.files[0].name, 'proof-clip.mp4');
  assert.deepEqual(payload.files[0].attachment, video);
  assert.equal(await loadModerationProof(m.guild, id, proofDetails('ban')), null);
});

test('legacy request reasons remain clean for TigerBot, but another bot cannot claim a reviewer or proof', async () => {
  const m = mock();
  const requestId = '987654321098765432';
  const id = await storeBanRequestAuditProof(m.guild, proofDetails('ban'), { name: 'proof-screenshot.png', data: png.toString('base64') });
  const reason = moderatorAuditReason(human, 'Confirmed abuse', id, requestId);
  const service = new ModerationAuditLogger(logger, at - 1000);
  await service.handleEntry(ownAudit(22, id, { reason, executorId: externalBot, executor: { id: externalBot, bot: true } }), m.guild);
  assert.equal(m.sent[0].payload.files, undefined);
  assert.match(field(m.sent[0].payload.embeds[0], 'Moderator / executor'), new RegExp(externalBot));
  assert.equal(field(m.sent[0].payload.embeds[0], 'Reason'), reason);
  const legacy = ownAudit(22, null, { reason: moderatorAuditReason(human, '[Ban request ' + requestId + '] Confirmed abuse') });
  const embed = buildModerationEmbed(legacy, bot);
  assert.equal(field(embed, 'Reason'), 'Confirmed abuse');
  await service.handleEntry(ownAudit(22, id, { reason }), m.guild);
  assert.deepEqual(m.sent.at(-1).payload.files[0].attachment, png);
});
