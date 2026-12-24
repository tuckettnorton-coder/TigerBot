import test from 'node:test';
import assert from 'node:assert/strict';
import { regularClaimPanel } from '../src/services/regularGiveawayClaims.js';

const draw = { messageId: '1', channelId: '2', ended: true, winnerIds: ['a','b'], endedAt: '2026-12-23T12:00:00Z' };
function setup(records) {
  const db = { get: () => structuredClone(records), set(key, value) { records = structuredClone(value); return true; } };
  return (user, ticket) => regularClaimPanel({ id: 'guild', client: { db } }, user, ticket, 'Example', Date.parse(draw.endedAt) + 1000);
}

test('different winners can each claim once and earlier draws flag missing claim history', async () => {
  const claim = setup([draw]);
  const results = await Promise.all([claim('a','10'), claim('b','11')]);
  for (const result of results) {
    assert.match(result.data.title, /Confirmed/);
    assert.match(result.data.description, /earlier tickets/);
  }
  assert.match((await claim('a','10')).data.title, /Confirmed/);
  assert.match((await claim('a','12')).data.description, /already claimed/);
  assert.match((await claim('b','13')).data.description, /already claimed/);
});

test('only current winners of completed regular draws in this guild qualify', async () => {
  const claim = setup([{ ...draw, winnerIds: ['b'], pastWinners: ['a'] }, { ...draw, cancelled: true },
    { ...draw, ended: false }, { ...draw, guildId: 'elsewhere' }, { ...draw, autoGiveawayId: 'auto' }]);
  assert.match((await claim('a','10')).data.description, /No matching/);
});

test('failed writes never confirm a claim', async () => {
  const db = { get: () => [draw], set: () => false };
  const result = await regularClaimPanel({ id: 'guild', client: { db } }, 'a', '10', 'Example', Date.parse(draw.endedAt) + 1000);
  assert.match(result.data.title, /Pending/);
  assert.equal(draw.regularClaims, undefined);
});
