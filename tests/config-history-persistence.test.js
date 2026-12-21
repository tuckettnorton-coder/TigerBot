import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MemoryStorage } from '../src/utils/memoryStorage.js';
import { appendConfigHistory, readConfigHistory, CONFIG_HISTORY_LIMIT } from '../src/services/config/configHistoryStore.js';

test('configuration history persists after restart, keeps the latest 100 entries, and does not lose simultaneous changes', async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tiger-history-test-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const filePath = path.join(dir, 'tigerbot-memory.json');
    const storage = new MemoryStorage({ filePath });
    const guildId = 'test-guild';
    const entries = Array.from({ length: 103 }, (_, i) => ({ key: 'prefix', oldValue: i - 1, newValue: i, changedBy: 'staff' }));
    await appendConfigHistory(storage, guildId, entries);
    await Promise.all([
        appendConfigHistory(storage, guildId, [{ key: 'a', newValue: 'first' }]),
        appendConfigHistory(storage, guildId, [{ key: 'b', newValue: 'second' }]),
    ]);

    const restarted = new MemoryStorage({ filePath });
    const history = await readConfigHistory(restarted, guildId, 100);
    assert.equal(history.length, CONFIG_HISTORY_LIMIT);
    assert.deepEqual(new Set(history.slice(0, 2).map(x => x.key)), new Set(['a', 'b']));
    assert.equal(history[2].newValue, 102);
    assert.equal(history.at(-1).newValue, 5);
    assert.equal((await readConfigHistory(restarted, guildId)).length, 20);
    assert.deepEqual(await readConfigHistory(restarted, 'other-guild'), []);
});

test('history does not overwrite an existing record if reading fails or report a rejected write as successful', async () => {
    let wrote = false;
    const db = { async getDurable() { throw new Error('read unavailable'); }, async set() { wrote = true; return true; } };
    await assert.rejects(appendConfigHistory(db, 'test', [{ key: 'setting' }]), /read unavailable/);
    assert.equal(wrote, false);
    db.getDurable = async () => [];
    db.set = async () => false;
    await assert.rejects(appendConfigHistory(db, 'test', [{ key: 'setting' }]), /Could not save/);
});
