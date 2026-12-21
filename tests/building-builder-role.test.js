import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILDING_PRICE_CHANNEL_ID, formatBuildingPriceMessage, loadBuildingPrices,
  normalizeBuildingBuilderRule, normalizeBuildingPriceData, migrateBuildingBuilderRole,
} from '../src/commands/Utility/building-update.js';

const oldRule = '- Only <@&1517213500655796265> <@&1536861272610709534> are allowed to build.';
const newRule = '- Only <@&1584402962455724052> are allowed to build.';
const data = {
  ...loadBuildingPrices(),
  under200: '6M',
  over200: '4M',
  farmMultiplierDays: '2',
  rules: oldRule + ' Do not ask regular staff to build for you.\n- All payments must go through <@1389750140213919856>.',
  ticket: 'Make a `Building Service` <#1504949441650622575> To Buy <@&1517213500655796265>',
};

test('Only the authorized builder roles are replaced; all prices and other mentions remain unchanged', () => {
  const expected = { ...data, rules: data.rules.replace(oldRule, newRule) };
  assert.deepEqual(normalizeBuildingPriceData(data), expected);
  assert.equal(data.rules.startsWith(oldRule), true);
  const content = formatBuildingPriceMessage(data);
  assert.ok(content.includes(newRule));
  assert.ok(content.includes('**+6M**'));
  assert.ok(content.includes('**11M Total**'));
  assert.ok(content.includes('**4M**'));
  assert.ok(content.includes('in 2 days.'));
  assert.ok(content.includes('**200M**'));
  assert.ok(content.includes(data.ticket));
  assert.ok(content.includes('<@&1528495941328441456>'));
  assert.equal(normalizeBuildingBuilderRule(content), content);
});

function makeFixture({ savedId = true, author = 'bot', content } = {}) {
  const original = content ?? formatBuildingPriceMessage(data).replace(newRule, oldRule);
  let state = { buildingPrices: { ...data }, buildingPriceMessage: original, unrelatedValue: 'unchanged', ...(savedId ? { buildingPriceMessageId: 'message' } : {}) };
  const edits = [];
  const message = { id: 'message', author: { id: author }, content: original, async edit(payload) { edits.push(payload); this.content = payload.content; return this; } };
  const channel = { id: BUILDING_PRICE_CHANNEL_ID, guild: { id: 'guild' }, messages: { fetch: async arg => typeof arg === 'object' ? new Map([[message.id, message]]) : message } };
  const client = { user: { id: 'bot' }, channels: { fetch: async id => { assert.equal(id, BUILDING_PRICE_CHANNEL_ID); return channel; } }, db: { get: async () => state, set: async (_key, newState) => { state = newState; } } };
  return { client, message, edits, original, getState: () => state };
}

for (const savedId of [true, false]) {
  test(`Existing bot-owned post is edited in place exactly once (saved ID: ${savedId})`, async () => {
    const fixture = makeFixture({ savedId });
    assert.equal(await migrateBuildingBuilderRole(fixture.client), true);
    assert.deepEqual(fixture.edits, [{ content: fixture.original.replace(oldRule, newRule), allowedMentions: { parse: [] } }]);
    assert.equal(fixture.getState().buildingPrices.rules, data.rules.replace(oldRule, newRule));
    assert.equal(fixture.getState().unrelatedValue, 'unchanged');
    assert.equal(await migrateBuildingBuilderRole(fixture.client), false);
    assert.equal(fixture.edits.length, 1);
  });
}

test('Posts not authored by this bot and other messages are not edited', async () => {
  for (const fixture of [makeFixture({ author: 'other' }), makeFixture({ content: oldRule })]) {
    assert.equal(await migrateBuildingBuilderRole(fixture.client), false);
    assert.equal(fixture.edits.length, 0);
  }
});
