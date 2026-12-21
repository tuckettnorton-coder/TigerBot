import test from 'node:test';
import assert from 'node:assert/strict';
import { getWarningResetCutoff, resetGuildWarningsOnce, isActiveWarning } from '../src/services/moderation/warningReset.js';

function storage() {
  const map = new Map();
  return { get: async (key, fallback = null) => map.get(key) ?? fallback, set: async (key, val) => { map.set(key, val); return true; } };
}

test('Reset applies once to all existing warnings of the target guild and preserves subsequent manual warnings', async () => {
  const store = storage();
  const old = [{ id: 1, timestamp: 500 }, { id: 2, timestamp: 900 }, { id: 800 }, { status: 'deleted', timestamp: 999 }];
  const otherGuild = await getWarningResetCutoff(store, 'other');
  assert.equal(otherGuild, null);
  assert.deepEqual(await resetGuildWarningsOnce(store, 'tiger', () => 1000), { cutoff: 1000, reset: true });
  const cutoff = await getWarningResetCutoff(store, 'tiger');
  assert.equal(old.filter(w => isActiveWarning(w, cutoff)).length, 0);
  assert.equal(old.filter(w => isActiveWarning(w, otherGuild)).length, 3);
  assert.equal(isActiveWarning({ timestamp: 1001 }, cutoff), true);
  assert.equal(isActiveWarning({ timestamp: 1002, status: 'deleted' }, cutoff), false);
  assert.deepEqual(await resetGuildWarningsOnce(store, 'tiger', () => 2000), { cutoff: 1000, reset: false });
  assert.equal(isActiveWarning({ timestamp: 1001 }, await getWarningResetCutoff(store, 'tiger')), true);
});

test('Failed resets do not report success and can be retried', async () => {
  let failed = true;
  const store = storage();
  const originalSet = store.set;
  store.set = async (...args) => failed ? false : originalSet(...args);
  await assert.rejects(resetGuildWarningsOnce(store, 'tiger', () => 1000), /persist/);
  assert.equal(await getWarningResetCutoff(store, 'tiger'), null);
  failed = false;
  assert.deepEqual(await resetGuildWarningsOnce(store, 'tiger', () => 1100), { cutoff: 1100, reset: true });
});
