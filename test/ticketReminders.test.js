import test from 'node:test';
import assert from 'node:assert/strict';
import { startTicketReminder, processTicketReminders } from '../src/services/ticketReminders.js';

test('unanswered tickets, inactivity, pagination and restart', async t => {
  const hour = 3600000;
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  const data = new Map(), cache = new Map(), sent = [];
  const client = {
    user: { id: '9' }, isReady: () => true,
    db: {
      list: async () => [...data.keys()], get: async key => data.get(key),
      set: async (key, value) => data.set(key, value), delete: async key => data.delete(key),
    },
    channels: { cache, fetch: async id => {
      if (!cache.has(id)) throw Object.assign(new Error('deleted'), { code: 10003 });
      return cache.get(id);
    } },
  };
  async function open(id) {
    const log = [];
    const channel = {
      id, client, createdTimestamp: Date.now(),
      add(user, content = '', bot = false) {
        const item = { id: String(+id + log.length + 1), author: { id: user, bot }, content, createdTimestamp: Date.now() };
        this.lastMessageId = item.id;
        log.push(item);
        return item;
      },
      messages: { fetch: async ({ after, limit }) => new Map(log.filter(m => +m.id > +after)
        .slice(0, limit).reverse().map(m => [m.id, m])) },
      send: async message => { sent.push(message); return channel.add('9', message.content, true); },
    };
    cache.set(id, channel);
    await startTicketReminder(channel, '1', '<@1> ||<@&2>|| <@&3> <@4> <@&2>', ['4', '5']);
    return channel;
  }
  const a = await open('1000'), b = await open('2000');
  t.mock.timers.tick(hour);
  a.add('8', '', true);
  a.add('1');
  for (let i = 0; i < 101; i++) b.add('1');
  b.add('6');
  await processTicketReminders(client);
  assert.equal(sent.length, 0);
  t.mock.timers.tick(hour);
  await processTicketReminders(client);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].allowedMentions, { parse: [], users: ['1', '4'], roles: ['2', '3'] });
  assert.equal(sent[0].content, "<@1> Hey, your ticket seems inactive. Come back! I've pinged the ticket staff again. <@&2> <@&3> <@4>");
  a.add('1');
  b.add('1');
  const restart = await import('../src/services/ticketReminders.js?restart');
  const run = () => restart.processTicketReminders(client);
  t.mock.timers.tick(71 * hour);
  await run();
  assert.equal(sent.length, 1);
  t.mock.timers.tick(hour);
  await Promise.all([run(), run()]);
  assert.equal(sent.length, 2);
  t.mock.timers.tick(80 * hour);
  await run();
  assert.equal(sent.length, 2);
  a.add('7');
  b.add('1');
  await run();
  cache.delete(b.id);
  t.mock.timers.tick(72 * hour);
  await run();
  assert.equal(sent.length, 3);
  assert.equal(data.size, 1);
});
