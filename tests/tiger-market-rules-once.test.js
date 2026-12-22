import test from 'node:test';
import assert from 'node:assert/strict';
import { postRulesOnce, RULES_CHANNEL_ID, RULES_POST_KEY, RULES_TEXT } from '../src/events/tigerMarketRulesOnce.js';

const botId = '1111111111111111111';
const postedId = '1999999999999999999';
const log = { info() {}, warn() {} };

function setup(options = {}) {
  const storage = options.storage ?? new Map();
  const calls = { channels: 0, history: 0, sent: [], writes: [] };
  const messages = options.messages ?? [];
  const db = {
    getStatus: () => ({ isPersistent: true }),
    async getDurable(key, fallback) { return storage.get(key) ?? fallback; },
    async set(key, value) {
      calls.writes.push(value.state);
      if (options.failFinalWrite && value.state === 'posted') return false;
      storage.set(key, value);
      return true;
    },
    async delete(key) { return storage.delete(key); },
  };
  const channel = {
    id: RULES_CHANNEL_ID,
    guildId: '555555555555555555',
    guild: { members: { me: {} } },
    isTextBased: () => true,
    isSendable: () => true,
    permissionsFor: () => ({ has: () => true }),
    messages: {
      async fetch({ limit, before }) {
        calls.history++;
        if (options.historyFail) throw new Error('Cannot read history');
        const page = messages.filter(message => !before || BigInt(message.id) < BigInt(before)).slice(0, limit);
        return new Map(page.map(message => [message.id, message]));
      },
    },
    async send(payload) {
      assert.equal(storage.get(RULES_POST_KEY)?.state, 'sending');
      calls.sent.push(payload);
      if (options.sendError) throw options.sendError;
      const message = { id: postedId, author: { id: botId }, embeds: payload.embeds.map(embed => embed.toJSON()) };
      messages.unshift(message);
      return message;
    },
  };
  const client = {
    db, user: { id: botId },
    channels: {
      async fetch(id) {
        assert.equal(id, RULES_CHANNEL_ID);
        calls.channels++;
        return channel;
      },
    },
  };
  return { client, db, channel, calls, storage, messages };
}

test('first startup sends exactly one rules embed; later startup does nothing even if the message was deleted', async () => {
  const s = setup();
  assert.equal(RULES_CHANNEL_ID, '1504917618736500807');
  assert.ok(RULES_TEXT.length <= 4096);
  assert.match(RULES_TEXT, /^# 🐯 Tiger Market \| Server Rules\n/);
  assert.equal((RULES_TEXT.match(/\*\*\d+\. /g) || []).length, 14);
  assert.ok(RULES_TEXT.includes('**43934**'));
  assert.deepEqual(await postRulesOnce(s.client, log), { status: 'posted', messageId: postedId });
  assert.equal(s.calls.sent.length, 1);
  const payload = s.calls.sent[0];
  assert.equal(payload.embeds.length, 1);
  assert.equal(payload.embeds[0].toJSON().description, RULES_TEXT);
  assert.equal(payload.embeds[0].toJSON().color, 0xf59e0b);
  assert.equal(payload.content, undefined);
  assert.deepEqual(payload.allowedMentions, { parse: [] });
  assert.equal(payload.enforceNonce, true);
  assert.deepEqual(s.calls.writes, ['sending', 'posted']);
  const restarted = setup({ storage: s.storage, messages: [] });
  assert.deepEqual(await postRulesOnce(restarted.client, log), { status: 'already-posted', messageId: postedId });
  assert.equal(restarted.calls.channels, 0);
  assert.equal(restarted.calls.sent.length, 0);
});

test('concurrent ready calls share one send', async () => {
  const s = setup();
  const results = await Promise.all([postRulesOnce(s.client, log), postRulesOnce(s.client, log)]);
  assert.equal(s.calls.sent.length, 1);
  assert.equal(results[0].messageId, results[1].messageId);
});

test('a successful Discord send with a failed final database write is recovered without posting again', async () => {
  const s = setup({ failFinalWrite: true });
  await assert.rejects(postRulesOnce(s.client, log), /persist/);
  assert.equal(s.calls.sent.length, 1);
  assert.equal(s.storage.get(RULES_POST_KEY).state, 'sending');
  const restarted = setup({ storage: s.storage, messages: s.messages });
  assert.equal((await postRulesOnce(restarted.client, log)).status, 'already-posted');
  assert.equal(restarted.calls.sent.length, 0);
  assert.equal(s.storage.get(RULES_POST_KEY).state, 'posted');
});

test('an ambiguous send error leaves a durable reservation and never automatically resends', async () => {
  const s = setup({ sendError: new Error('Network timeout') });
  await assert.rejects(postRulesOnce(s.client, log), /Network timeout/);
  assert.equal(s.storage.get(RULES_POST_KEY).state, 'sending');
  const restarted = setup({ storage: s.storage });
  assert.deepEqual(await postRulesOnce(restarted.client, log), { status: 'uncertain' });
  assert.equal(restarted.calls.sent.length, 0);
});

test('a definite Discord rejection may be retried after permission is fixed', async () => {
  const s = setup({ sendError: Object.assign(new Error('Missing permissions'), { status: 403 }) });
  await assert.rejects(postRulesOnce(s.client, log), /Missing permissions/);
  assert.equal(s.storage.has(RULES_POST_KEY), false);
  const restarted = setup({ storage: s.storage });
  assert.equal((await postRulesOnce(restarted.client, log)).status, 'posted');
  assert.equal(restarted.calls.sent.length, 1);
});

test('no send occurs if persistent storage, write, history, or channel permissions are unavailable', async () => {
  const nonPersistent = setup();
  nonPersistent.db.getStatus = () => ({ isPersistent: false });
  await assert.rejects(postRulesOnce(nonPersistent.client, log), /Persistent storage/);
  const failedRead = setup();
  failedRead.db.getDurable = async () => { throw new Error('DB read failed'); };
  await assert.rejects(postRulesOnce(failedRead.client, log), /DB read failed/);
  const failedWrite = setup();
  failedWrite.db.set = async () => false;
  await assert.rejects(postRulesOnce(failedWrite.client, log), /persist/);
  const failedHistory = setup({ historyFail: true });
  await assert.rejects(postRulesOnce(failedHistory.client, log), /history/);
  const permissions = setup();
  permissions.channel.permissionsFor = () => ({ has: () => false });
  await assert.rejects(postRulesOnce(permissions.client, log), /permissions|requires/);
  for (const s of [nonPersistent, failedRead, failedWrite, failedHistory, permissions]) {
    assert.equal(s.calls.sent.length, 0);
    assert.equal(s.storage.has(RULES_POST_KEY), false);
  }
});

test('existing bot-owned panel is recovered even if it is more than 100 messages back', async () => {
  const messages = Array.from({ length: 100 }, (_, i) => ({
    id: String(BigInt(postedId) + BigInt(100 - i)), author: { id: 'other-user' }, embeds: [{ description: RULES_TEXT }],
  }));
  messages.push({ id: postedId, author: { id: botId }, embeds: [{ description: RULES_TEXT }] });
  const s = setup({ messages });
  assert.equal((await postRulesOnce(s.client, log)).status, 'already-posted');
  assert.equal(s.calls.history, 2);
  assert.equal(s.calls.sent.length, 0);
});
