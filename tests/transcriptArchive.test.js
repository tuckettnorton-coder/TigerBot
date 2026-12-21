import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  TranscriptArchive, createTranscriptToken, transcriptArchiveDirectory, canAccessTranscript,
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
