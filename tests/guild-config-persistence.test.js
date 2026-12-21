import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MemoryStorage } from '../src/utils/memoryStorage.js';
import { readGuildConfig } from '../src/utils/database/guildConfigStorage.js';
import { patchGuildConfig } from '../src/services/config/guildConfig.js';
import { PostgreSQLDatabase } from '../src/utils/postgresDatabase.js';
import { getGuildConfigKey } from '../src/utils/database/keys.js';

const guildId = '123456789012345678';

test('file-backed config is read even when PostgreSQL is unavailable, and patches preserve saved settings', async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tiger-config-test-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const filePath = path.join(dir, 'tigerbot-memory.json');
    const original = new MemoryStorage({ filePath });
    const key = getGuildConfigKey(guildId);
    await original.set(key, { prefix: '!saved', dmOnClose: false, ticketTranscriptChannelId: '987654321098765432' });

    const storage = new MemoryStorage({ filePath });
    const client = { db: {
        isAvailable: () => false,
        get: (...args) => storage.get(...args),
        getDurable: (...args) => storage.get(...args),
        set: (...args) => storage.set(...args),
    }};
    const config = await readGuildConfig(client, guildId);
    assert.equal(config.prefix, '!saved');
    assert.equal(config.dmOnClose, false);
    assert.equal(config.ticketTranscriptChannelId, '987654321098765432');

    await patchGuildConfig(client, guildId, { prefix: '!new' });
    const restarted = new MemoryStorage({ filePath });
    const saved = await restarted.get(key);
    assert.equal(saved.prefix, '!new');
    assert.equal(saved.dmOnClose, false);
    assert.equal(saved.ticketTranscriptChannelId, '987654321098765432');
});

test('a failed or invalid configuration read rejects updates instead of writing defaults', async () => {
    let writes = 0;
    const client = { db: {
        get() { throw new Error('forgiving get must not be called'); },
        async getDurable() { throw new Error('storage down'); },
        async set() { writes++; return true; },
    }};
    await assert.rejects(patchGuildConfig(client, guildId, { prefix: '!' }));
    assert.equal(writes, 0);
    client.db.getDurable = async () => 'invalid config';
    await assert.rejects(patchGuildConfig(client, guildId, { prefix: '!' }));
    assert.equal(writes, 0);
    client.db.getDurable = async () => null;
    assert.equal(typeof (await readGuildConfig(client, guildId)).prefix, 'string');
});

test('strict PostgreSQL guild config reads distinguish missing records from SQL failures', async () => {
    const pg = new PostgreSQLDatabase();
    pg.isConnected = true;
    pg.pool = { async query(sql, values) {
        assert.match(sql, /SELECT config FROM/);
        assert.deepEqual(values, [guildId]);
        return { rows: [{ config: { prefix: '!saved' } }] };
    }};
    assert.deepEqual(await pg.getDurable(getGuildConfigKey(guildId)), { prefix: '!saved' });
    pg.pool.query = async () => ({ rows: [] });
    assert.equal(await pg.getDurable(getGuildConfigKey(guildId), null), null);
    pg.pool.query = async () => { throw new Error('SQL temporarily unavailable'); };
    await assert.rejects(pg.getDurable(getGuildConfigKey(guildId)), /SQL temporarily unavailable/);
});
