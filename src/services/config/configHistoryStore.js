import { Mutex } from '../../utils/mutex.js';

export const CONFIG_HISTORY_LIMIT = 100;
const historyKey = guildId => `guild:${guildId}:config-change-history`;

async function readHistory(db, guildId) {
    const key = historyKey(guildId);
    const value = typeof db.getDurable === 'function'
        ? await db.getDurable(key, null)
        : await db.get(key, null);
    if (value === null) return [];
    if (!Array.isArray(value)) throw new Error('Saved configuration history is invalid');
    return value;
}

// Retain the existing 100-entry limit, with no time-based expiration.
// Serialize read/append/write so concurrent staff changes cannot drop entries.
export async function appendConfigHistory(db, guildId, entries) {
    if (!db || !guildId || !Array.isArray(entries)) throw new Error('Configuration history storage is unavailable');
    if (!entries.length) return;
    const key = historyKey(guildId);
    return Mutex.runExclusive(key, async () => {
        const history = await readHistory(db, guildId);
        const next = [...history, ...entries].slice(-CONFIG_HISTORY_LIMIT);
        if (await db.set(key, next, null) !== true) throw new Error('Could not save configuration history');
    });
}

export async function readConfigHistory(db, guildId, limit = 20) {
    if (!db || !guildId) throw new Error('Configuration history storage is unavailable');
    const count = Math.max(0, Math.min(CONFIG_HISTORY_LIMIT, Math.floor(Number(limit) || 0)));
    if (!count) return [];
    return (await readHistory(db, guildId)).slice(-count).reverse();
}
