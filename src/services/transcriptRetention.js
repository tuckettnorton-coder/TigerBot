import { expiredTranscript } from './transcriptArchive.js';

export const TRANSCRIPT_PREFIX = 'transcripts:';
export const MESSAGE_PREFIX = 'transcript_messages:';

export async function purgeTranscripts(archive, db, now = Date.now(), warn = console.warn) {
  const expired = await archive.purgeExpired(now, warn);
  const keys = [];
  const read = key => db.getDurable ? db.getDurable(key) : db.get(key);
  for (const key of await db.list(TRANSCRIPT_PREFIX)) {
    if (!key.startsWith(TRANSCRIPT_PREFIX)) continue;
    const token = key.slice(TRANSCRIPT_PREFIX.length);
    // Avoid loading large base64 mirrors while their close timestamp is recent.
    if (/^transcript:\d{17,20}:\d{13}:[a-f0-9]{16}$/.test(token) &&
        !expired.has(token) && !expiredTranscript(token, null, now)) continue;
    const record = await read(key);
    if (record && expiredTranscript(token, record.createdAt, now)) {
      expired.add(token);
      keys.push(key);
    }
  }
  for (const key of await db.list(MESSAGE_PREFIX)) {
    if (!key.startsWith(MESSAGE_PREFIX)) continue;
    const token = await read(key);
    if (expired.has(token) || expiredTranscript(token, null, now)) keys.push(key);
  }
  if (keys.length) await db.deleteMany(keys);
  return { archivesAndMirrors: expired.size, databaseKeys: keys.length };
}
