import test from 'node:test';
import assert from 'node:assert/strict';
import command from '../src/commands/Core/message.js';

function makeInteraction({ format = null, message = 'Hello Tiger Market!', sendable = true, fail = false } = {}) {
  const sent = [], replies = [];
  const channel = {
    id: '123456789012345678',
    isTextBased: () => true,
    isSendable: () => sendable,
    async send(payload) {
      if (fail) throw new Error('Missing permissions');
      sent.push(payload);
    },
  };
  const interaction = {
    options: {
      getChannel: name => name === 'channel' ? channel : null,
      getString: name => name === 'format' ? format : message,
    },
    async reply(payload) { replies.push(payload); },
  };
  return { interaction, sent, replies };
}

test('the message command offers optional Panel and No Panel choices without changing required options', () => {
  const options = command.data.toJSON().options;
  assert.ok(options.find(o => o.name === 'channel').required);
  assert.ok(options.find(o => o.name === 'message').required);
  const format = options.find(o => o.name === 'format');
  assert.equal(format.required, false);
  assert.deepEqual(format.choices, [{ name: 'Panel', value: 'panel' }, { name: 'No Panel', value: 'plain' }]);
});

test('Panel sends the supplied message as an embed and confirms privately', async () => {
  const { interaction, sent, replies } = makeInteraction({ format: 'panel' });
  await command.execute(interaction);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].content, undefined);
  assert.equal(sent[0].embeds[0].toJSON().description, 'Hello Tiger Market!');
  assert.equal(sent[0].embeds[0].toJSON().color, 0xf59e0b);
  assert.equal(replies[0].ephemeral, true);
});

test('No Panel and omitted format both preserve the existing plain-text and mention behavior', async () => {
  for (const format of [null, 'plain']) {
    const { interaction, sent, replies } = makeInteraction({ format, message: 'Hi @everyone' });
    await command.execute(interaction);
    assert.deepEqual(sent, [{ content: 'Hi @everyone', allowedMentions: { parse: ['users', 'roles', 'everyone'] } }]);
    assert.equal(replies[0].ephemeral, true);
  }
});

test('messages exceeding the selected format limit get a private error before sending', async () => {
  for (const [format, limit] of [['panel', 4096], ['plain', 2000]]) {
    const { interaction, sent, replies } = makeInteraction({ format, message: 'x'.repeat(limit + 1) });
    await command.execute(interaction);
    assert.equal(sent.length, 0);
    assert.match(replies[0].content, new RegExp(limit.toLocaleString('en-US')));
    assert.equal(replies[0].ephemeral, true);
  }
});

test('unsendable channels and send failures still return private errors', async () => {
  for (const settings of [{ sendable: false }, { fail: true }]) {
    const { interaction, sent, replies } = makeInteraction(settings);
    await command.execute(interaction);
    assert.equal(sent.length, 0);
    assert.match(replies[0].content, /cannot send|could not send/);
    assert.equal(replies[0].ephemeral, true);
  }
});
