import { db } from '../utils/database.js';
import { purgeTranscripts, TRANSCRIPT_PREFIX, MESSAGE_PREFIX } from './transcriptRetention.js';
import { TranscriptArchive, expiredTranscript } from './transcriptArchive.js';

const archive = new TranscriptArchive();
const closeRequests = new Map();
let runningCleanup;
export function cleanupTranscripts() {
  runningCleanup ??= purgeTranscripts(archive, db)
    .finally(() => { runningCleanup = null; });
  return runningCleanup;
}
const TICKET_OWNER_PREFIX = 'ticket_owners:';
const CLOSE_REQUEST_PREFIX = 'close_requests:';

function closeRequestValue(ticketId, expiresAt, messageId, source) {
  return {
    ticketId: String(ticketId),
    expiresAt: Number(expiresAt),
    ...(messageId ? { messageId: String(messageId) } : {}),
    ...(source === 'manual' || source === 'spawner_price_update' ? { source } : {}),
  };
}

export async function saveCloseRequest(ticketId, expiresAt, messageId, source) {
  if (!ticketId || !Number.isFinite(Number(expiresAt))) return;
  const value = closeRequestValue(ticketId, expiresAt, messageId, source);
  // Keep an in-process copy as a fallback when persistent storage is unavailable.
  closeRequests.set(value.ticketId, value);
  try {
    if (!db.initialized) await db.initialize();
    if (typeof db.set === 'function') {
      await db.set(`${CLOSE_REQUEST_PREFIX}${ticketId}`, value);
    }
  } catch (error) {
    console.warn(`Could not persist close request ${ticketId}: ${error.message}`);
  }
}

export async function getCloseRequest(ticketId) {
  if (!ticketId) return null;
  const cached = closeRequests.get(String(ticketId));
  try {
    if (!db.initialized) await db.initialize();
    if (typeof db.get === 'function') {
      const saved = await db.get(`${CLOSE_REQUEST_PREFIX}${ticketId}`, null);
      if (saved?.expiresAt) {
        const value = closeRequestValue(ticketId, saved.expiresAt, saved.messageId, saved.source);
        closeRequests.set(value.ticketId, value);
        return value;
      }
    }
  } catch (error) {
    console.warn(`Could not load close request ${ticketId}: ${error.message}`);
  }
  return cached || null;
}

export async function clearCloseRequest(ticketId) {
  if (!ticketId) return;
  closeRequests.delete(String(ticketId));
  try {
    if (!db.initialized) await db.initialize();
    if (typeof db.delete === 'function') {
      await db.delete(`${CLOSE_REQUEST_PREFIX}${ticketId}`);
    }
  } catch (error) {
    console.warn(`Could not clear close request ${ticketId}: ${error.message}`);
  }
}

export async function listCloseRequests() {
  const requests = new Map(closeRequests);
  try {
    if (!db.initialized) await db.initialize();
    if (typeof db.list === 'function') {
      const keys = await db.list(CLOSE_REQUEST_PREFIX);
      for (const key of keys) {
        const saved = await db.get(key, null);
        if (saved?.ticketId && saved?.expiresAt) {
          const value = closeRequestValue(saved.ticketId, saved.expiresAt, saved.messageId, saved.source);
          requests.set(value.ticketId, value);
          closeRequests.set(value.ticketId, value);
        }
      }
    }
  } catch (error) {
    console.warn(`Could not list persisted close requests: ${error.message}`);
  }
  return [...requests.values()];
}


async function readStoredValue(key) {
  if (!db.initialized) await db.initialize();
  if (typeof db.getDurable === 'function') return db.getDurable(key, null);
  return db.get(key, null);
}

async function writeStoredValue(key, value) {
  if (!db.initialized) await db.initialize();
  // Both PostgreSQL and TigerBot's file-backed storage support non-expiring
  // values. isAvailable() means PostgreSQL only, not persistent storage.
  if (await db.set(key, value, null) !== true) throw new Error('Persistent storage rejected the write.');
}

export async function storeTranscript(token, buffer, fileName, scope, closedAt = Date.now()) {
  const entry = { buffer: Buffer.from(buffer), fileName, createdAt: closedAt, scope };
  try {
    await archive.save(token, entry);
  } catch (error) {
    console.error(`Could not save transcript ${token}: ${error.message}`);
    // Do not delete a ticket if its only transcript could not be saved.
    throw new Error('The transcript could not be saved to persistent storage. The ticket was left open; please try again after checking storage.');
  }

  // When PostgreSQL is connected, keep a second copy until the retention sweep there.
  // Local file-backed hosts already have the dedicated archive; avoid
  // putting ever-growing base64 transcript files into their main JSON DB.
  try {
    if (!db.initialized) await db.initialize();
    if (db.isAvailable?.()) {
      await writeStoredValue(`${TRANSCRIPT_PREFIX}${token}`, {
        fileName, createdAt: entry.createdAt, scope, buffer: entry.buffer.toString('base64'),
      });
    }
  } catch (error) {
    console.warn(`Transcript ${token} saved locally but PostgreSQL backup failed: ${error.message}`);
  }
}

export async function getTranscript(token) {
  if (!token) return null;
  let archiveError;
  try {
    const saved = await archive.read(token);
    if (saved) return expiredTranscript(token, saved.createdAt) ? null : saved;
  } catch (error) {
    archiveError = error;
    console.warn(`Could not read local transcript ${token}: ${error.message}`);
  }

  // Support older download panels, including legacy records in either
  // PostgreSQL or the file-backed JSON database, and the PostgreSQL mirror.
  const saved = await readStoredValue(`${TRANSCRIPT_PREFIX}${token}`);
  if (saved?.buffer && saved?.fileName) {
    if (expiredTranscript(token, saved.createdAt)) return null;
    const buffer = Buffer.from(saved.buffer, 'base64');
    if (!buffer.length) throw new Error('Stored transcript file is empty.');
    return { buffer, fileName: saved.fileName, createdAt: saved.createdAt, scope: saved.scope };
  }
  if (archiveError) throw archiveError;
  return null;
}

export async function bindTranscriptMessage(messageId, token) {
  // New buttons contain their archive token, so even an interrupted message
  // mapping write cannot make them stop working after a restart.
  try {
    await writeStoredValue(`${MESSAGE_PREFIX}${messageId}`, token);
  } catch (error) {
    console.warn(`Could not persist transcript message mapping ${messageId}: ${error.message}`);
  }
}

export async function getTranscriptForMessage(messageId) {
  if (!messageId) return null;
  const token = await readStoredValue(`${MESSAGE_PREFIX}${messageId}`);
  return token ? getTranscript(token) : null;
}

export async function bindTicketOwner(ticketId, ownerId) {
  if (!ticketId || !ownerId) return;
  try {
    await writeStoredValue(`${TICKET_OWNER_PREFIX}${ticketId}`, String(ownerId));
  } catch (error) {
    console.warn(`Could not persist ticket owner ${ticketId}: ${error.message}`);
  }
}

export async function getTicketOwner(ticketId) {
  if (!ticketId) return null;
  try {
    const ownerId = await readStoredValue(`${TICKET_OWNER_PREFIX}${ticketId}`);
    return ownerId ? String(ownerId) : null;
  } catch (error) {
    console.warn(`Could not load ticket owner ${ticketId}: ${error.message}`);
  }
  return null;
}
