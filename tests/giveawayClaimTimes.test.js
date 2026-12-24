import test from 'node:test';
import assert from 'node:assert/strict';
import { BIG_CHANNEL_ID, DAILY_CHANNEL_ID, QUICK_CHANNEL_ID, execute } from '../src/commands/Giveaway/giveawayrulesupdate.js';
import { parseTimes } from '../src/interactions/modals/giveaway_rules_update_modal.js';
import { regularClaimPanel } from '../src/services/regularGiveawayClaims.js';
import button from '../src/interactions/buttons/giveaway/auto_giveaway_claim.js';
import modal from '../src/interactions/modals/auto_giveaway_claim_submit.js';
import { getUpdateStateKey } from '../src/utils/updateState.js';

const hour = 3600000, start = Date.parse('2026-12-23T00:00:00Z');
const rules = parseTimes('Quick Drops: 15 minutes\nDaily Giveaways: 2 days\nBig Giveaways: 1h30m');
function fixture(channelId) {
  const draw = { channelId, messageId: '123', winnerIds: ['456'], ended: true,
    endedAt: new Date(start).toISOString(), prize: '200m', regularClaimsTracked: true };
  const data = new Map([[getUpdateStateKey('guild'), { giveawayRules: { ...rules } }], ['guild:guild:giveaways', [draw]]]);
  const client = { db: { get: k => structuredClone(data.get(k)), set: (k,v) => data.set(k, structuredClone(v)) } };
  const guild = { id: 'guild', client };
  return { client, draw, data, saved: data.get(getUpdateStateKey('guild')).giveawayRules,
    claim: (elapsed, id = 'ticket') => regularClaimPanel(guild, '456', id, 'Player', start + elapsed) };
}

for (const [channel, duration] of [[DAILY_CHANNEL_ID, 48*hour], [BIG_CHANNEL_ID, 1.5*hour],
  [QUICK_CHANNEL_ID, hour/4], ['other', 24*hour]]) {
  test('deadline is exclusive and late attempts do not reserve a win in ' + channel, async () => {
    const { claim, data } = fixture(channel);
    const late = (await claim(duration)).toJSON();
    assert.equal(late.color, 0xed4245);
    assert.match(late.title, /Denied/);
    assert.match(late.fields[2].value, new RegExp(String((start + duration)/1000)));
    assert.equal(data.get('guild:guild:giveaways')[0].regularClaims, undefined);
    assert.match((await claim(duration - 1)).data.title, /Confirmed/);
  });
}

test('rule edits apply immediately and reopening the editor uses persisted times', async () => {
  const { client, saved, claim } = fixture(QUICK_CHANNEL_ID);
  assert.match((await claim(hour)).data.title, /Denied/);
  saved.quickTime = '2 hours';
  await execute({ client, guildId: 'guild', showModal: m =>
    assert.match(m.toJSON().components[0].components[0].value, /Quick Drops: 2 hours/) });
  assert.match((await claim(hour)).data.title, /Confirmed/);
  saved.quickTime = '10m';
  assert.match((await claim(hour, 'duplicate')).data.description, /already claimed/);
});

test('an expired quick drop does not block an older valid win', async () => {
  const { claim, data, draw } = fixture(QUICK_CHANNEL_ID);
  data.get('guild:guild:giveaways').push({ ...draw, messageId: '124', channelId: 'other',
    endedAt: new Date(start - hour).toISOString() });
  assert.match((await claim(hour)).data.description, /124/);
  assert.match((await claim(hour, 'next')).data.description, /missed/);
});

test('automatic claims recheck saved rules on submission and return a private denial panel', async () => {
  const { client, draw, saved } = fixture(DAILY_CHANNEL_ID);
  Object.assign(draw, { autoGiveawayId: 'daily', autoClaimOpenedAt: start });
  const args = ['123', '456', String(start)];
  let shown, response;
  const interaction = { inGuild: () => true, message: {}, user: { id: '456' }, channelId: DAILY_CHANNEL_ID,
    guildId: 'guild', createdTimestamp: start + 25*hour, showModal: m => shown = m,
    deferReply: v => assert.equal(v.flags, 64), editReply: v => response = v, reply: v => response = v };
  await button.execute(interaction, client, args);
  assert.ok(shown);
  saved.dailyTime = '12 hours';
  await modal.execute(interaction, client, args);
  assert.match(response.embeds[0].data.description, /12 hours/);
  await button.execute(interaction, client, args);
  assert.equal(response.flags, 64);
  assert.equal(response.embeds[0].data.color, 0xed4245);
  assert.equal(draw.autoClaimTickets, undefined);
});

test('malformed durations and duplicate channel labels are rejected', () => {
  for (const value of ['0 hours', 'tomorrow', '24', '-1h']) {
    assert.throws(() => parseTimes('Quick Drops: ' + value + '\nBig Giveaways: 1h\nDaily Giveaways: 2h'));
  }
  assert.throws(() => parseTimes('Quick Drops: 1h\nQuick Drops: 2h\nDaily Giveaways: 2h'));
});
