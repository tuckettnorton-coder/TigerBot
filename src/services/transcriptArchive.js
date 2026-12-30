import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Keep transcript archives alongside the persistent database, not in RAM,
// the application's source directory, or Discord's temporary attachment URLs.
export function transcriptArchiveDirectory(env = process.env, cwd = process.cwd()) {
  const dataDir = env.TIGERBOT_STORAGE_FILE
    ? path.dirname(path.resolve(cwd, env.TIGERBOT_STORAGE_FILE))
    : path.resolve(cwd, env.TIGERBOT_DATA_DIR || env.DATA_DIR || 'data');
  return path.join(dataDir, 'transcripts');
}

const TOKEN_PATTERN = /^transcript:(\d{17,20}):(\d{1,16})(?::([a-f0-9]{16}))?$/;

export const TRANSCRIPT_LIFETIME = 90 * 24 * 60 * 60 * 1000;

export function expiredTranscript(token, createdAt, now = Date.now()) {
  const value = createdAt ?? TOKEN_PATTERN.exec(String(token))?.[2];
  const time = typeof value === 'string' && /^\d{4}-/.test(value) ? Date.parse(value) : Number(value);
  return Number.isSafeInteger(time) && time > 0 && time <= now - TRANSCRIPT_LIFETIME;
}

export function createTranscriptToken(channelId, closedAt = Date.now()) {
  const token = `transcript:${channelId}:${closedAt}:${randomBytes(8).toString('hex')}`;
  if (!TOKEN_PATTERN.test(token)) throw new Error('Invalid transcript ticket ID.');
  return token;
}

function entryName(token) {
  const match = TOKEN_PATTERN.exec(String(token || ''));
  if (!match) return null;
  return [match[1], match[2], match[3]].filter(Boolean).join('-');
}

export class TranscriptArchive {
  constructor(directory = transcriptArchiveDirectory()) {
    this.directory = directory;
  }

  async save(token, entry) {
    const name = entryName(token);
    if (!name || !Buffer.isBuffer(entry.buffer) || !entry.buffer.length || !entry.fileName) {
      throw new Error('Invalid transcript archive entry.');
    }

    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporary = await mkdtemp(path.join(this.directory, '.pending-'));
    try {
      // Atomically expose the completed archive only after both files are
      // written and flushed. Each ticket closure gets a separate directory.
      await writeFile(path.join(temporary, 'transcript.html'), entry.buffer, { mode: 0o600, flush: true });
      await writeFile(path.join(temporary, 'metadata.json'), JSON.stringify({
        token,
        fileName: entry.fileName,
        createdAt: entry.createdAt,
        scope: entry.scope,
      }), { mode: 0o600, flush: true });
      await rename(temporary, path.join(this.directory, name));
    } catch (error) {
      await rm(temporary, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  async purgeExpired(now, warn = console.warn) {
    const expired = new Set();
    let entries;
    try {
      entries = await readdir(this.directory, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return expired;
      throw error;
    }
    for (const item of entries) {
      if (!item.isDirectory() || !/^\d{17,20}-\d{1,16}(?:-[a-f0-9]{16})?$/.test(item.name)) continue;
      const directory = path.join(this.directory, item.name);
      try {
        const metadata = path.join(directory, 'metadata.json');
        const record = JSON.parse(await readFile(metadata, 'utf8'));
        if (entryName(record.token) !== item.name || !expiredTranscript(record.token, record.createdAt, now)) continue;
        // Never recursively delete arbitrary files in the data directory.
        await rm(path.join(directory, 'transcript.html'), { force: true });
        await rm(metadata);
        expired.add(record.token);
        await rmdir(directory);
      } catch (error) {
        warn('Transcript cleanup skipped ' + item.name + ': ' + error.message);
      }
    }
    return expired;
  }

  async read(token) {
    const name = entryName(token);
    if (!name) return null;
    const directory = path.join(this.directory, name);
    let metadata;
    try {
      metadata = JSON.parse(await readFile(path.join(directory, 'metadata.json'), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    if (metadata.token !== token || !metadata.fileName) throw new Error('Invalid transcript archive metadata.');
    const buffer = await readFile(path.join(directory, 'transcript.html'));
    if (!buffer.length) throw new Error('Transcript archive is empty.');
    return { buffer, fileName: metadata.fileName, createdAt: metadata.createdAt, scope: metadata.scope };
  }
}

// Discord already checks message visibility for button interactions. Also
// bind modern download buttons to their original private log channel or
// their ticket creator's DM so a token alone cannot disclose a transcript.
export function canAccessTranscript(entry, { guildId, channelId, userId }) {
  const scope = entry?.scope;
  if (!scope?.guildId || !scope.ownerId) return false;
  if (guildId) return Boolean(scope.transcriptChannelId && guildId === scope.guildId && channelId === scope.transcriptChannelId);
  return userId === scope.ownerId;
}
