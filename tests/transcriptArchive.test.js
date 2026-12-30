import { purgeTranscripts } from '../src/services/transcriptRetention.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  expiredTranscript, TRANSCRIPT_LIFETIME, TranscriptArchive, createTranscriptToken, transcriptArchiveDirectory, canAccessTranscript,
} from '../src/services/transcriptArchive.js';

const guildId = '111111111111111111';
const ownerId = '222222222222222222';
const channelId = '333333333333333333';
const ticketId = '444444444444444444';
const scope = { guildId, ownerId, transcriptChannelId: channelId };

test('archive saves real HTML on persistent disk and retrieves independent old/new tickets after a restart', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tigerbot-transcript-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = 'transcript:444444444444444444:1600000000000';
  const second = createTranscriptToken(ticketId);
  const third = createTranscriptToken(ticketId);
  assert.notEqual(second, third);
  assert.ok(('download_transcript:' + second).length <= 100);
  const oldEntry = { buffer: Buffer.from('<html>old ticket 🐯</html>'), fileName: 'old.html', createdAt: 1600000000000, scope };
  const newEntry = { buffer: Buffer.from('<html>new ticket</html>'), fileName: 'new.html', createdAt: Date.now(), scope };
  const archive = new TranscriptArchive(dir);
  await archive.save(first, oldEntry);
  await archive.save(second, newEntry);
  await archive.save(third, newEntry);

  // A newly constructed archive has no in-process cache or DB dependency.
  const restarted = new TranscriptArchive(dir);
  assert.deepEqual(await restarted.read(first), oldEntry);
  assert.deepEqual(await restarted.read(second), newEntry);
  assert.deepEqual(await restarted.read(third), newEntry);
  assert.deepEqual(await readFile(path.join(dir, '444444444444444444-1600000000000', 'transcript.html')), oldEntry.buffer);
  assert.equal(await restarted.read('transcript:444444444444444444:1500000000000'), null);
  assert.equal(await restarted.read('../../private'), null);
  await assert.rejects(archive.save('../../private', oldEntry), /Invalid transcript/);
  await assert.rejects(archive.save(first, newEntry)); // No overwriting older tickets.
  assert.deepEqual(await restarted.read(first), oldEntry);
});

test('archive respects configured persistent storage paths', () => {
  assert.equal(transcriptArchiveDirectory({}, '/home/container'), '/home/container/data/transcripts');
  assert.equal(transcriptArchiveDirectory({ DATA_DIR: '/mounted/data' }), '/mounted/data/transcripts');
  assert.equal(transcriptArchiveDirectory({ TIGERBOT_DATA_DIR: '/persist', DATA_DIR: '/other' }), '/persist/transcripts');
  assert.equal(transcriptArchiveDirectory({ TIGERBOT_STORAGE_FILE: '/custom/tigerbot-memory.json', DATA_DIR: '/other' }), '/custom/transcripts');
});

test('archive write errors are rejected rather than treated as successful storage', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tigerbot-bad-archive-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const notADirectory = path.join(dir, 'not-a-directory');
  await writeFile(notADirectory, 'blocked');
  const archive = new TranscriptArchive(notADirectory);
  await assert.rejects(archive.save(createTranscriptToken(ticketId), { buffer: Buffer.from('test'), fileName: 'test.html', createdAt: 1, scope }));
});

test('download scope permits only the original guild log channel and ticket owner DM', () => {
  const entry = { scope };
  assert.equal(canAccessTranscript(entry, { guildId, channelId, userId: 'staff' }), true);
  assert.equal(canAccessTranscript(entry, { guildId, channelId: 'other', userId: ownerId }), false);
  assert.equal(canAccessTranscript(entry, { guildId: 'anotherGuild', channelId, userId: ownerId }), false);
  assert.equal(canAccessTranscript(entry, { guildId: null, userId: ownerId }), true);
  assert.equal(canAccessTranscript(entry, { guildId: null, userId: 'other' }), false);
  assert.equal(canAccessTranscript({}, { guildId, channelId, userId: ownerId }), false);
});

test('five closures expire together, next day survives restart, mirrors and buttons follow', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tigerbot-retention-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const day = 86400000;
  const start = 1700000000000;
  assert.equal(TRANSCRIPT_LIFETIME, 90 * day);
  const archive = new TranscriptArchive(dir);
  const data = new Map([['ticket_owners:1', 'owner'], ['close_requests:2', 'open']]);
  const db = {
    list: prefix => [...data.keys()].filter(key => key.startsWith(prefix)),
    get: key => data.get(key),
    deleteMany: keys => keys.forEach(key => data.delete(key)),
  };
  const tokens = [];
  for (let i = 0; i < 6; i++) {
    const createdAt = i === 5 ? start + day : start;
    const token = createTranscriptToken(ticketId, createdAt);
    tokens.push(token);
    await archive.save(token, { createdAt, fileName: 'ticket.html', buffer: Buffer.from('content'), scope });
    if (i !== 1) data.set('transcripts:' + token, { createdAt, buffer: 'YQ==' });
    data.set('transcript_messages:' + i, token);
  }
  const expiry = start + 90 * day;
  assert.equal(expiredTranscript(tokens[0], start, expiry - 1), false);
  assert.equal(expiredTranscript(tokens[0], start, expiry), true);
  assert.equal((await purgeTranscripts(archive, db, expiry - 1)).archivesAndMirrors, 0);
  const restarted = new TranscriptArchive(dir);
  assert.equal((await purgeTranscripts(restarted, db, expiry)).archivesAndMirrors, 5);
  for (const token of tokens.slice(0, 5)) {
    assert.equal(await restarted.read(token), null);
    assert.equal(data.has('transcripts:' + token), false);
  }
  assert.ok(await restarted.read(tokens[5]));
  assert.equal(data.size, 4);
  assert.equal((await purgeTranscripts(restarted, db, expiry)).databaseKeys, 0);
  assert.equal((await purgeTranscripts(restarted, db, expiry + day)).archivesAndMirrors, 1);
  assert.deepEqual([...data.keys()], ['ticket_owners:1', 'close_requests:2']);
});

test('legacy database-only transcripts expire without a local archive', async () => {
  const data = new Map([['transcripts:old', { createdAt: '2020-01-01T00:00:00Z' }],
    ['transcript_messages:3', 'old'], ['transcripts:unknown', { createdAt: 'bad' }]]);
  await purgeTranscripts({ purgeExpired: async () => new Set() }, {
    list: prefix => [...data.keys()].filter(key => key.startsWith(prefix)),
    getDurable: key => data.get(key), deleteMany: keys => keys.forEach(key => data.delete(key)),
  });
  assert.deepEqual([...data.keys()], ['transcripts:unknown']);
});
