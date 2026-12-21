import test from 'node:test';
import assert from 'node:assert/strict';
import { resetGuildWarningsOnce } from '../src/services/moderation/warningReset.js';
import {
  WARNING_LOG_CHANNEL_ID, WarningAuditLogger, toWarningAuditEvent, buildWarningAuditEmbed,
} from '../src/services/moderation/warningAuditLogger.js';

const userId = '123456789012345678';
const moderatorId = '234567890123456789';
const timestamp = Date.now();
const logger = { error() {} };
function event(overrides = {}) {
  return { action: 'User Warned', reason: 'Spamming chat', metadata: {
    userId, moderatorId, warningId: 123, totalWarns: 2, timestamp, dmStatus: 'Delivered',
  }, ...overrides };
}
function mock() {
  const storage = new Map(), sent = [];
  let fail = false;
  const guild = { id: 'guild', available: true,
    channels: { cache: new Map() },
    client: { db: {
      async get(key) { return storage.has(key) ? structuredClone(storage.get(key)) : null; },
      async set(key, value) { storage.set(key, structuredClone(value)); },
    } },
  };
  guild.channels.cache.set(WARNING_LOG_CHANNEL_ID, {
    guildId: guild.id, isTextBased: () => true,
    async send(payload) { if (fail) throw new Error('Missing permissions'); sent.push(payload); },
  });
  return { guild, sent, setFailure: value => { fail = value; } };
}
const field = (embed, name) => embed.fields.find(f => f.name === name)?.value;

test('warning panel includes both users, exact reason, count, DM status, case and timestamp', () => {
  const warning = toWarningAuditEvent(event(), 9);
  const embed = buildWarningAuditEmbed(warning);
  assert.match(embed.title, /Member Warned/);
  assert.match(field(embed, 'User'), new RegExp(userId));
  assert.match(field(embed, 'Moderator'), new RegExp(moderatorId));
  assert.equal(embed.description, '**Reason:**\nSpamming chat');
  assert.equal(field(embed, 'Total active warnings'), '2');
  assert.equal(field(embed, 'DM notification'), 'Delivered');
  assert.match(embed.footer.text, /Case #9/);
  assert.equal(embed.timestamp, new Date(timestamp).toISOString());
});

test('failed DM is recorded accurately, not mistaken for a failed warning', () => {
  const e = event();
  e.metadata.dmStatus = 'Could not deliver';
  const embed = buildWarningAuditEmbed(toWarningAuditEvent(e, 10));
  assert.equal(field(embed, 'DM notification'), 'Could not deliver');
  assert.equal(field(embed, 'Total active warnings'), '2');
});

test('warning views, removals and other punishments do not trigger new warning logs', () => {
  for (const action of ['Warnings Viewed', 'Warning Removed', 'Member Kicked']) {
    assert.equal(toWarningAuditEvent(event({ action }), 1), null);
  }
});

test('only configured guild sends warnings and repeated warning ID is logged once', async () => {
  const m = mock();
  const service = new WarningAuditLogger(logger);
  await Promise.all([service.record(m.guild, event(), 1), service.record(m.guild, event(), 1)]);
  await service.flush(m.guild);
  assert.equal(m.sent.length, 1);
  assert.deepEqual(m.sent[0].allowedMentions, { parse: [] });
  assert.equal(m.sent[0].enforceNonce, true);
  m.guild.channels.cache.clear();
  assert.equal(await service.record(m.guild, event(), 2), false);
  assert.equal(m.sent.length, 1);
});

test('retry a failed log with persistent queue on restart without duplicate delivery', async () => {
  const m = mock();
  const service = new WarningAuditLogger(logger);
  m.setFailure(true);
  assert.equal(await service.record(m.guild, event(), 3), true);
  await service.flush(m.guild);
  assert.equal(m.sent.length, 0);
  m.setFailure(false);
  const restarted = new WarningAuditLogger(logger);
  await restarted.flush(m.guild);
  await restarted.flush(m.guild);
  assert.equal(m.sent.length, 1);
});

test('long reason fits Discord embed limit', () => {
  const embed = buildWarningAuditEmbed(toWarningAuditEvent(event({ reason: 'a'.repeat(6000) }), 1));
  assert.ok(embed.description.length <= 4096);
  assert.ok(embed.description.endsWith('…'));
});


test('Automatic filter events never generate a warning audit post', () => {
  const e = event();
  e.metadata.automatic = true;
  assert.equal(toWarningAuditEvent(e, 11), null);
});

test('A warning reset discards pre-reset queued notifications but retains new manual warning logs', async () => {
  const m = mock();
  const service = new WarningAuditLogger(logger);
  m.setFailure(true);
  await service.record(m.guild, event(), 12);
  await service.flush(m.guild);
  await resetGuildWarningsOnce(m.guild.client.db, m.guild.id, () => timestamp + 1);
  m.setFailure(false);
  await service.flush(m.guild);
  assert.equal(m.sent.length, 0);
  const manual = event();
  manual.metadata.warningId = 124;
  manual.metadata.timestamp = timestamp + 2;
  await service.record(m.guild, manual, 13);
  await service.flush(m.guild);
  assert.equal(m.sent.length, 1);
  assert.match(m.sent[0].embeds[0].footer.text, /Case #13/);
});
