import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TicketLifecycleLogger, inferTicketMetadata, buildTicketLifecycleEmbed,
  TICKET_LIFECYCLE_LOG_CHANNEL_ID, TICKET_LIFECYCLE_REASON_PREFIX,
} from '../src/services/tickets/ticketLifecycleLogger.js';

const owner = '123456789012345678';
const staff = '234567890123456789';
const bot = '345678901234567890';
const code = '2468';
const silentLogger = { error() {} };
const field = (payload, name) => payload.embeds[0].fields.find(f => f.name === name)?.value;

function mock() {
  const kv = new Map(), sent = [];
  let fail = false;
  const guild = {
    id: 'testguild',
    available: true,
    client: { user: { id: bot }, db: {
      async get(key) { return kv.has(key) ? structuredClone(kv.get(key)) : null; },
      async set(key, value) { kv.set(key, structuredClone(value)); },
    } },
    channels: { cache: new Map() },
  };
  guild.channels.cache.set(TICKET_LIFECYCLE_LOG_CHANNEL_ID, {
    guildId: guild.id, isTextBased: () => true,
    async send(payload) { if (fail) throw new Error('Missing permission'); sent.push(payload); },
  });
  const channel = {
    guild, type: 0, id: '456789012345678901', createdTimestamp: Date.now() - 60_000,
    name: 'building-2468', parent: { name: 'Building/Diging' },
    topic: `Ticket owner: ${owner} | This is the start of the #building-2468 private channel. | Ticket service: building_services`,
  };
  guild.channels.cache.set(channel.id, channel);
  return { guild, channel, sent, kv, setFailure: value => { fail = value; } };
}

test('service metadata preserves building and digging even when renamed', () => {
  const { channel } = mock();
  channel.name = 'new-name-2468';
  assert.equal(inferTicketMetadata(channel, null, null).service, 'Building services');
  channel.topic = `Ticket owner: ${owner} | This is the start of the #digging-2468 private channel.`;
  assert.equal(inferTicketMetadata(channel, null, null).service, 'Digging services');
  channel.topic = `Ticket owner: ${owner} | This is the start of the #unidentified-2468 private channel.`;
  assert.equal(inferTicketMetadata(channel, null, null).service, 'Building/Diging');
});

test('logs create, rename, close once in designated channel with owner, actor and service', async () => {
  const { guild, channel, sent } = mock();
  const lifecycle = new TicketLifecycleLogger(silentLogger);
  await lifecycle.created(channel, { ownerId: owner, typeId: 'building_services', code });
  await lifecycle.created(channel, { ownerId: owner, typeId: 'building_services', code });
  const snapshot = await lifecycle.capture(channel);
  channel.name = 'farm-order-2468';
  await lifecycle.renamed(channel, snapshot, staff, 'building-2468', channel.name, 'TigerBot /rename');
  // Ignore the matching gateway event from the bot's own direct hook.
  await lifecycle.audit({ action: 11, id: '1', targetId: channel.id, executorId: bot,
    reason: TICKET_LIFECYCLE_REASON_PREFIX + ' Ticket renamed', changes: [{ key: 'name', old: 'building-2468', new: channel.name }] }, guild);
  await lifecycle.closed(channel, snapshot, staff, 'Ticket close confirmed');
  await lifecycle.closed(channel, snapshot, staff, 'Duplicate closure');
  await lifecycle.flush(guild);
  assert.deepEqual(sent.map(p => p.embeds[0].title), ['🎫 Ticket Created', '✏️ Ticket Renamed', '🔒 Ticket Closed']);
  for (const p of sent) {
    assert.equal(field(p, 'Service'), 'Building services');
    assert.equal(field(p, 'Section'), 'Building/Diging');
    assert.match(field(p, 'Ticket owner'), new RegExp(owner));
    assert.deepEqual(p.allowedMentions, { parse: [] });
  }
  assert.match(field(sent[1], 'Renamed by'), new RegExp(staff));
  assert.equal(field(sent[1], 'Old name'), '#building-2468');
  assert.equal(field(sent[1], 'New name'), '#farm-order-2468');
  assert.match(field(sent[2], 'Closed by'), new RegExp(staff));
});

test('native manual rename and deletion use exact audit actors and avoid duplicates', async () => {
  const { guild, channel, sent } = mock();
  const lifecycle = new TicketLifecycleLogger(silentLogger);
  await lifecycle.capture(channel);
  const entry = { action: 11, id: 'native-rename', targetId: channel.id, executorId: staff,
    changes: [{ key: 'name', old: 'building-2468', new: 'renamed-2468' }] };
  await Promise.all([lifecycle.audit(entry, guild), lifecycle.audit(entry, guild)]);
  await lifecycle.audit({ action: 11, id: 'not-name', targetId: channel.id, executorId: staff,
    changes: [{ key: 'topic', old: 'old', new: 'new' }] }, guild);
  guild.channels.cache.delete(channel.id);
  await lifecycle.audit({ action: 12, id: 'native-delete', targetId: channel.id, executorId: staff }, guild);
  await lifecycle.flush(guild);
  assert.equal(sent.length, 2);
  assert.equal(field(sent[0], 'New name'), '#renamed-2468');
  assert.match(field(sent[1], 'Closed by'), new RegExp(staff));
  assert.equal(field(sent[1], 'Ticket'), '#renamed-2468');
});

test('retries saved logs after permissions return and survives restart', async () => {
  const m = mock();
  const lifecycle = new TicketLifecycleLogger(silentLogger);
  m.setFailure(true);
  await lifecycle.created(m.channel, { ownerId: owner, typeId: 'building_services' });
  await lifecycle.flush(m.guild);
  assert.equal(m.sent.length, 0);
  m.setFailure(false);
  const restarted = new TicketLifecycleLogger(silentLogger);
  await restarted.flush(m.guild);
  await restarted.flush(m.guild);
  assert.equal(m.sent.length, 1);
});

test('legacy ticket using stored owner retains section and can be closed again after reopen', async () => {
  const { guild, channel, sent } = mock();
  const lifecycle = new TicketLifecycleLogger(silentLogger);
  channel.name = 'ticket-35';
  channel.topic = '';
  channel.parent.name = 'Legacy Support';
  await guild.client.db.set(`guild:${guild.id}:ticket:${channel.id}`, { userId: owner, status: 'open' });
  const meta = await lifecycle.capture(channel);
  assert.equal(meta.service, 'Legacy Support');
  await lifecycle.record(guild, meta, { type: 'close', actorId: staff, id: 'close1' });
  await lifecycle.reopened(channel);
  await lifecycle.record(guild, meta, { type: 'close', actorId: staff, id: 'close2' });
  await lifecycle.flush(guild);
  assert.equal(sent.length, 2);
});

test('unrelated channels and guilds never generate ticket log entries', async () => {
  const { guild, channel, sent } = mock();
  const lifecycle = new TicketLifecycleLogger(silentLogger);
  channel.topic = 'regular chat';
  assert.equal(await lifecycle.capture(channel), null);
  await lifecycle.audit({ action: 12, id: 'unrelated', targetId: channel.id, executorId: staff }, guild);
  guild.channels.cache.delete(TICKET_LIFECYCLE_LOG_CHANNEL_ID);
  await lifecycle.created(channel, { ownerId: owner, typeId: 'support' });
  assert.equal(sent.length, 0);
});

test('close panel has ticket code, duration and name even after channel deletion', () => {
  const { channel } = mock();
  const metadata = inferTicketMetadata(channel, null, null);
  const embed = buildTicketLifecycleEmbed({ ...metadata, type: 'close', actorId: staff, at: channel.createdTimestamp + 120000 });
  const payload = { embeds: [embed] };
  assert.equal(field(payload, 'Ticket code'), '2468');
  assert.equal(field(payload, 'Time open'), '2 minutes');
  assert.equal(field(payload, 'Ticket'), '#building-2468');
});

test('delete audit recovers an existing service ticket even before the startup scan', async () => {
  const { guild, channel, sent } = mock();
  const lifecycle = new TicketLifecycleLogger(silentLogger);
  guild.channels.cache.delete(channel.id);
  await lifecycle.audit({ action: 12, id: 'before-scan', targetId: channel.id, executorId: staff,
    changes: [{ key: 'name', old: channel.name }, { key: 'topic', old: channel.topic }, { key: 'type', old: 0 }] }, guild);
  await lifecycle.flush(guild);
  assert.equal(sent.length, 1);
  assert.equal(field(sent[0], 'Service'), 'Building services');
});
