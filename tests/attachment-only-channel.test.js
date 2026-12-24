import test from 'node:test';
import assert from 'node:assert/strict';
import { Collection, PermissionsBitField, PermissionFlagsBits } from 'discord.js';
import { enforceAttachmentOnlyChannel, ATTACHMENT_ONLY_CHANNEL_ID } from '../src/services/attachmentOnlyChannelService.js';
import messageCreate from '../src/events/messageCreate.js';
import messageUpdate from '../src/events/messageUpdate.js';

let nextId = 0;

function fixture({ content = 'hello', files = 0, roles = [], administrator = false,
  owner = false, channelId = ATTACHMENT_ONLY_CHANNEL_ID, bot = false, webhook = false } = {}) {
  let deletions = 0;
  let notifications = 0;
  const notice = async () => { notifications++; };
  const member = {
    roles: { cache: new Collection(roles.map(id => [id, { id }])) },
    permissions: new PermissionsBitField(administrator ? PermissionFlagsBits.Administrator : 0n),
  };
  const message = {
    id: String(++nextId),
    channelId, content, member,
    author: { id: 'user', tag: 'user', bot, send: notice },
    guild: { id: 'guild', ownerId: owner ? 'user' : 'owner', members: { fetch: async () => member } },
    attachments: new Collection(Array.from({ length: files }, (_, i) => [String(i), { name: 'file-' + i }])),
    webhookId: webhook ? 'hook' : null,
    channel: { send: notice },
    reply: notice,
    delete: async () => { deletions++; },
  };
  return { message, deletions: () => deletions, notifications: () => notifications };
}

test('deletes text, link, emoji and sticker-only posts silently', async () => {
  for (const content of ['hello', 'https://example.com/image.png', '😃', '', '/command']) {
    const f = fixture({ content });
    assert.equal(await enforceAttachmentOnlyChannel(f.message), true);
    assert.equal(f.deletions(), 1);
    assert.equal(f.notifications(), 0);
  }
});

test('allows files with or without captions, including multiple files', async () => {
  for (const options of [{ files: 1, content: '' }, { files: 1 }, { files: 2, content: 'caption https://example.com' }]) {
    const f = fixture(options);
    assert.equal(await enforceAttachmentOnlyChannel(f.message), false);
    assert.equal(f.deletions(), 0);
    assert.equal(f.notifications(), 0);
  }
});

test('exempts Staff Team, Media Mod, Administrator and the guild owner', async () => {
  for (const options of [{ roles: ['1513634231480483991'] }, { roles: ['1585461267785846784'] },
    { administrator: true }, { owner: true }]) {
    const f = fixture(options);
    assert.equal(await enforceAttachmentOnlyChannel(f.message), false);
    assert.equal(f.deletions(), 0);
    assert.equal(f.notifications(), 0);
  }
});

test('does not exempt unrelated roles or affect other channels or bots', async () => {
  const f = fixture({ roles: ['1529641819040645341'] });
  assert.equal(await enforceAttachmentOnlyChannel(f.message), true);
  for (const options of [{ channelId: 'other' }, { bot: true }, { webhook: true }]) {
    const allowed = fixture(options);
    assert.equal(await enforceAttachmentOnlyChannel(allowed.message), false);
    assert.equal(allowed.deletions(), 0);
  }
});

test('fetches missing members to honor exemptions and skips unverifiable users', async () => {
  for (const options of [{ administrator: true }, { roles: ['1585461267785846784'] }, {}]) {
    const f = fixture(options);
    f.message.member = null;
    assert.equal(await enforceAttachmentOnlyChannel(f.message), Object.keys(options).length === 0);
    assert.equal(f.deletions(), Object.keys(options).length === 0 ? 1 : 0);
  }
  const unknown = fixture();
  unknown.message.member = null;
  unknown.message.guild.members.fetch = async () => { throw new Error('Forbidden'); };
  assert.equal(await enforceAttachmentOnlyChannel(unknown.message), false);
  assert.equal(unknown.deletions(), 0);
});

test('MessageCreate deletes a disallowed post before downstream handlers', async () => {
  const f = fixture();
  let downstreamCalls = 0;
  await messageCreate.execute(f.message, { db: { get: async () => { downstreamCalls++; } } });
  assert.equal(f.deletions(), 1);
  assert.equal(f.notifications(), 0);
  assert.equal(downstreamCalls, 0);
});

test('MessageUpdate removes a post if a normal member edits away its last attachment', async () => {
  const old = fixture({ files: 1 }).message;
  const f = fixture();
  await messageUpdate.execute(old, f.message);
  assert.equal(f.deletions(), 1);
  assert.equal(f.notifications(), 0);
});

test('message edits removing attachments preserve role and admin exemptions', async () => {
  for (const options of [{ roles: ['1513634231480483991'] }, { roles: ['1585461267785846784'] }, { administrator: true }]) {
    const old = fixture({ ...options, files: 1 }).message;
    const f = fixture(options);
    await messageUpdate.execute(old, f.message);
    assert.equal(f.deletions(), 0);
    assert.equal(f.notifications(), 0);
  }
});

test('partial messages are fetched before deciding whether an attachment exists', async () => {
  for (const files of [0, 1]) {
    const f = fixture({ files });
    const partial = { ...f.message, partial: true, attachments: new Collection(), fetch: async () => f.message };
    assert.equal(await enforceAttachmentOnlyChannel(partial), files === 0);
    assert.equal(f.deletions(), files === 0 ? 1 : 0);
  }
});
