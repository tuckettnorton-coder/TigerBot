import test from 'node:test';
import assert from 'node:assert/strict';
import { makeSponsorSegment, renderSponsorProgressBar, prepareSponsorProgressEmojis } from '../src/services/sponsorProgressBar.js';

test('custom progress segments are valid tiny PNG files', () => {
  const segment = makeSponsorSegment('gold', 'left');
  assert.deepEqual([...segment.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(segment.readUInt32BE(16), 64);
  assert.equal(segment.readUInt32BE(20), 64);
  assert.ok(segment.length < 1000);
});

test('prepares 9 original application emoji segments once and reuses them', async () => {
  const emojis = new Map();
  let created = 0;
  const client = { application: { emojis: {
    async fetch() { return emojis; },
    async create({ name, attachment }) {
      assert.ok(Buffer.isBuffer(attachment));
      const emoji = { id: String(++created), name };
      emojis.set(emoji.id, emoji);
      return emoji;
    },
  } } };
  const first = await prepareSponsorProgressEmojis(client);
  const second = await prepareSponsorProgressEmojis(client);
  assert.equal(created, 9);
  assert.deepEqual(first, second);
  const bar = renderSponsorProgressBar(60, true, second);
  assert.ok(bar.startsWith(first.gold_left));
  assert.ok(bar.endsWith(first.track_right));
  assert.ok(renderSponsorProgressBar(100, false, second).endsWith(first.red_right));
  assert.equal(renderSponsorProgressBar(50, true), '🟨'.repeat(5) + '⬛'.repeat(5));
});

test('falls back when application emojis are unavailable', async () => {
  assert.equal(await prepareSponsorProgressEmojis({}), null);
});
