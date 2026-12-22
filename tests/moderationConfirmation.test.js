import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PRIVATE_MODERATION_REPLY, confirmModerationAction } from '../src/utils/moderationConfirmation.js';

const logger = { warn() {} };
function fixture(overrides = {}) {
  const calls = [];
  const record = name => async payload => { calls.push({ name, payload }); };
  const interaction = {
    deferred: true, replied: false, ephemeral: true,
    editReply: record('edit'), reply: record('reply'), followUp: record('followUp'),
    deleteReply: record('delete'), user: { send: record('dm') },
    ...overrides,
  };
  return { interaction, calls };
}

test('successful moderation command edits the private reply with plain text and no embeds', async () => {
  const { interaction, calls } = fixture();
  assert.equal(PRIVATE_MODERATION_REPLY.flags, 64);
  assert.equal(await confirmModerationAction(interaction, 'Member banned.', logger), true);
  assert.deepEqual(calls, [{ name: 'edit', payload: {
    content: '✅ Member banned.', allowedMentions: { parse: [] }, embeds: [], components: [],
  } }]);
});

test('unacknowledged slash command replies privately', async () => {
  const { interaction, calls } = fixture({ deferred: false, ephemeral: null });
  await confirmModerationAction(interaction, 'Warning issued.', logger);
  assert.equal(calls[0].name, 'reply');
  assert.equal(calls[0].payload.flags, 64);
  assert.equal(calls[0].payload.embeds, undefined);
});

test('dismissed ephemeral original has only an ephemeral follow-up', async () => {
  const { interaction, calls } = fixture({ editReply: async () => { throw Object.assign(new Error('Unknown message'), { code: 10008 }); } });
  await confirmModerationAction(interaction, 'Timeout removed.', logger);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'followUp');
  assert.equal(calls[0].payload.flags, 64);
});

test('pre-existing public acknowledgment is removed and only moderator receives DM', async () => {
  const { interaction, calls } = fixture({ ephemeral: false });
  await confirmModerationAction(interaction, 'Member kicked.', logger);
  assert.deepEqual(calls.map(c => c.name), ['delete', 'dm']);
});

test('prefix commands cannot post private interactions; confirmation goes only to the moderator DM', async () => {
  const { interaction, calls } = fixture({ _isPrefixCommand: true, ephemeral: false });
  await confirmModerationAction(interaction, 'Member unbanned.', logger);
  assert.deepEqual(calls.map(c => c.name), ['dm']);
  assert.equal(interaction.replied, true);
});

test('closed moderator DMs never cause a public fallback', async () => {
  const { interaction, calls } = fixture({ _isPrefixCommand: true, user: { send: async () => { throw new Error('DMs closed'); } } });
  assert.equal(await confirmModerationAction(interaction, 'Member timed out.', logger), false);
  assert.deepEqual(calls, []);
});

test('each punishment and reversal command uses private defer and plain-text confirmation', async () => {
  for (const name of ['ban', 'kick', 'timeout', 'untimeout', 'warn', 'unban']) {
    const source = await readFile(new URL(`../src/commands/Moderation/${name}.js`, import.meta.url), 'utf8');
    assert.match(source, /safeDefer\(interaction, PRIVATE_MODERATION_REPLY\)/, name);
    assert.match(source, /await confirmModerationAction\(interaction, /, name);
    assert.doesNotMatch(source, /successEmbed\(/, name);
  }
  const handlers = await readFile(new URL('../src/handlers/warningHandlers.js', import.meta.url), 'utf8');
  assert.equal((handlers.match(/safeDefer\(interaction, PRIVATE_MODERATION_REPLY\)/g) || []).length, 2);
  assert.equal((handlers.match(/await confirmModerationAction\(interaction,/g) || []).length, 2);
  assert.doesNotMatch(handlers, /successEmbed\(/);
});

test('only ban and kick register optional proof uploads, forward the attachment, and retain private confirmations', async () => {
  for (const name of ['ban', 'kick']) {
    const source = await readFile(new URL(`../src/commands/Moderation/${name}.js`, import.meta.url), 'utf8');
    assert.match(source, /addAttachmentOption\(\(option\) =>\s*option\.setName\("proof"\)/);
    assert.match(source, /getAttachment\?\.\("proof"\)/);
    assert.match(source, /reason,\s*proof,\s*\}\);/);
  }
  for (const name of ['timeout', 'untimeout', 'warn', 'unban']) {
    const source = await readFile(new URL(`../src/commands/Moderation/${name}.js`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /setName\("proof"\)/);
  }
  const service = await readFile(new URL('../src/services/moderation/moderationService.js', import.meta.url), 'utf8');
  for (const kind of ['ban', 'kick']) {
    assert.match(service, new RegExp(`const proofId = await prepareProof\\(guild, '${kind}'`));
  }
  assert.equal((service.match(/moderatorAuditReason\(moderator\.id, reason, proofId\)/g) || []).length, 2);
  // The evidence reference is only in the Discord audit reason, never the member's DM.
  assert.match(service, /withRemovalNotice\(user, \{ guild, action: 'ban', reason \}/);
  assert.match(service, /withRemovalNotice\(member\.user, \{ guild, action: 'kick', reason \}/);
});
