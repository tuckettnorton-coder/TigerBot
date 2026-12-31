import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TranscriptArchive, createTranscriptToken, TRANSCRIPT_LIFETIME } from '../src/services/transcriptArchive.js';
import { sendTranscript, ticketHistory, transcriptState } from '../src/services/actionTranscripts.js';
import { openActionView, actionButton } from '../src/services/actionView.js';
import { memberActions } from '../src/services/memberActions.js';

const id = '1504946935197597878';
const scope = { guildId: 'g', ownerId: 'u', transcriptChannelId: 'log' };
const entry = { fileName: 'ticket.html', buffer: Buffer.from('ticket'), scope, createdAt: Date.now() };
const token = createTranscriptToken(id, entry.createdAt);
const ticket = { id, token, closedAt: entry.createdAt, code: '#123' };
const db = data => ({ list: async prefix => Object.keys(data).filter(k => k.startsWith(prefix)), get: async key => data[key] });

test('local and mirror records merge with history and exclude other owners and guilds', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'actions-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const archive = new TranscriptArchive(dir);
  await archive.save(token, entry);
  await archive.save(createTranscriptToken('1504946935197597879'), { ...entry, scope: { ...scope, ownerId: 'other' } });
  const database = db({
    ['transcripts:' + token]: entry,
    ['transcripts:' + createTranscriptToken('1504946935197597880')]: entry,
    ['transcripts:' + createTranscriptToken('1504946935197597881')]: { ...entry, scope: { ...scope, guildId: 'other' } },
    ticket_lifecycle_meta_g_1: { ticketId: id, code: '123', ownerId: 'u', createdAt: Date.now(), status: 'closed' },
    ticket_lifecycle_meta_g_2: { ticketId: '2', ownerId: 'u', status: 'closed', changes: [{ type: 'close', at: Date.now() - TRANSCRIPT_LIFETIME }] },
    ticket_lifecycle_meta_g_3: { ticketId: '3', ownerId: 'u', status: 'open' },
    ticket_lifecycle_meta_g_4: { ticketId: '4', ownerId: 'u', status: 'closed' },
  });
  const rows = await memberActions(database, 'g', 'u');
  const tickets = await ticketHistory(database, 'g', 'u', rows, dir);
  assert.equal(tickets[0].code, '#123');
  assert.equal(tickets[0].token, token);
  assert.deepEqual(tickets.map(transcriptState).sort(), ['Download','Download','Expired','Open','Unavailable']);
});

test('only authorized staff receive the selected attachment and stale buttons fail closed', async () => {
  let allowed = true, sent = 0;
  const i = {
    user: { id: 'staff', send: async payload => { sent++; assert.deepEqual(payload.files[0].attachment, entry.buffer); } },
    guild: { members: { fetch: async () => ({}) }, channels: { fetch: async () => ({ guildId: 'g', permissionsFor: () => ({ has: () => allowed }) }) } },
    deferReply: async payload => assert.equal(payload.flags, 64), editReply: payload => payload.content,
  };
  const send = (record = entry, item = ticket) => sendTranscript(i, { guild: 'g', target: 'u' }, item, async () => record);
  assert.match(await send(), /sent/);
  allowed = false;
  assert.match(await send(), /access/);
  allowed = true;
  assert.match(await send({ ...entry, scope: { ...scope, ownerId: 'other' } }), /unavailable/);
  assert.match(await send(entry, { ...ticket, closedAt: Date.now() - TRANSCRIPT_LIFETIME }), /expired/);
  assert.match(await send({ ...entry, createdAt: Date.now() - TRANSCRIPT_LIFETIME }), /expired/);
  assert.equal(sent, 1);
  i.user.send = async () => { throw new Error('blocked'); };
  assert.match(await send(), /Allow direct messages/);
});

test('ticket buttons match page numbers and moderation stays separate', async () => {
  const data = {};
  for (let n = 0; n < 7; n++) data['transcripts:' + createTranscriptToken(String(BigInt(id) + BigInt(n)))] = entry;
  const i = { id: 'panel', user: { id: 'staff' }, guildId: 'g', client: { db: db(data) },
    deferUpdate() {}, editReply: payload => payload, update: payload => payload };
  const rows = [{ title: 'Ban', detail: 'staff' }, { title: 'Rename', ticketChange: true }];
  const panel = openActionView(i, { id: 'u', username: 'user' }, rows);
  const click = (page, label) => actionButton({ ...i, customId: page.components.flatMap(r => r.components).find(b => b.label === label).custom_id });
  assert.equal((await click(panel, 'Moderation')).embeds[0].fields.length, 1);
  const first = await click(panel, 'Tickets');
  assert.equal(first.components[2].components.length, 5);
  const last = await click(first, 'Next');
  assert.equal(last.components[2].components[0].label, 'Download 6');
  assert.equal(last.embeds[0].fields.length, 2);
});
