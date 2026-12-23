import { ChannelType, Collection } from 'discord.js';
import { loadPrices } from '../src/commands/Utility/spawner-update.js';
import {
  getUpdatedTicketCalculation,
  buildUpdatedSpawnerPriceEmbed,
  hasSpawnerPriceChanges,
  refreshOpenSpawnerTickets,
} from '../src/services/spawnerTicketPriceRefresh.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateSpawnerPrice, buildSpawnerCalculationMessage, buildSpawnerMultiCalculationMessage } from '../src/utils/spawnerPricing.js';

test('Sell tickets deduct 2% and display both original and after-tax totals', async () => {
  const result = await calculateSpawnerPrice({ trade: 'sell', spawnerType: 'skeleton', amount: 10 });
  assert.equal(result.total, 75_000_000);
  assert.equal(result.taxDeduction, 1_500_000);
  assert.equal(result.totalAfterTax, 73_500_000);
  const message = buildSpawnerCalculationMessage(result);
  assert.match(message, /Cost without taxes:\*\* 75M/);
  assert.match(message, /2% tax deducted:\*\* -1\.5M/);
  assert.match(message, /Cost with taxes: 73\.5M/);
});

test('Sell tax applies to updated prices, not just default spawner prices', async () => {
  const client = { db: { get: async () => ({ spawnerPrices: { skeleton: { sell3: '10M' } } }) } };
  const result = await calculateSpawnerPrice({ trade: 'sell', spawnerType: 'skeleton', amount: 10, client, guildId: 'test' });
  assert.equal(result.total, 100_000_000);
  assert.equal(result.taxDeduction, 2_000_000);
  assert.equal(result.totalAfterTax, 98_000_000);
});

test('Buy tickets preserve their existing price without any tax deduction', async () => {
  const result = await calculateSpawnerPrice({ trade: 'buy', spawnerType: 'skeleton', amount: 10 });
  assert.equal(result.total, 90_000_000);
  assert.equal(result.taxDeduction, 0);
  assert.equal(result.totalAfterTax, result.total);
  const message = buildSpawnerCalculationMessage(result);
  assert.match(message, /Total: 90M/);
  assert.doesNotMatch(message, /Cost with taxes|2% tax deducted/);
});

test('The 64+ sell tier still applies before deducting tax', async () => {
  const result = await calculateSpawnerPrice({ trade: 'sell', spawnerType: 'skeleton', amount: 64 });
  assert.equal(result.tier, '64');
  assert.equal(result.total, 64 * 7_600_000);
  assert.equal(result.taxDeduction, Math.round(result.total * 0.02));
  assert.equal(result.totalAfterTax, result.total - result.taxDeduction);
});

test('Multi-spawner sell calculations show the combined 2% deduction', async () => {
  const results = await Promise.all([
    calculateSpawnerPrice({ trade: 'sell', spawnerType: 'skeleton', amount: 10 }),
    calculateSpawnerPrice({ trade: 'sell', spawnerType: 'creeper', amount: 10 }),
  ]);
  const message = buildSpawnerMultiCalculationMessage(results);
  assert.match(message, /Cost without taxes:\*\* 155M/);
  assert.match(message, /2% tax deducted:\*\* -3\.1M/);
  assert.match(message, /Cost with taxes: 151\.9M/);
});

test('Multi-spawner buy calculations remain unchanged', async () => {
  const results = await Promise.all([
    calculateSpawnerPrice({ trade: 'buy', spawnerType: 'skeleton', amount: 10 }),
    calculateSpawnerPrice({ trade: 'buy', spawnerType: 'creeper', amount: 10 }),
  ]);
  const message = buildSpawnerMultiCalculationMessage(results);
  assert.match(message, /Grand Total: 220M/);
  assert.doesNotMatch(message, /Cost with taxes|2% tax deducted/);
});

const oldPrices = loadPrices();
const revised = (spawner, patch) => ({
  ...oldPrices,
  [spawner]: { ...oldPrices[spawner], ...patch },
});
const answers = (trade, type, amount) => ({ buy_or_sell: trade, spawner_type: type, amount });

test('Only the exact mob, buy/sell side and quantity tier trigger an update', () => {
  const next = revised('skeleton', { sell64: '10M' });
  assert.equal(getUpdatedTicketCalculation(answers('buy', 'skeleton', '64'), oldPrices, next), null);
  assert.equal(getUpdatedTicketCalculation(answers('sell', 'skeleton', '63'), oldPrices, next), null);
  assert.equal(getUpdatedTicketCalculation(answers('sell', 'creeper', '64'), oldPrices, next), null);
  const sale = getUpdatedTicketCalculation(answers('sell', 'skeleton', '64'), oldPrices, next);
  assert.equal(sale.unitPrice, 10_000_000);
  assert.equal(sale.total, 640_000_000);
  assert.equal(sale.taxDeduction, 12_800_000);
  assert.equal(sale.totalAfterTax, 627_200_000);
});

test('Equal numeric rates do not count as updates, even with changed formatting', () => {
  const next = revised('skeleton', { buy3: '9000000', buy64: '8.900m' });
  assert.equal(hasSpawnerPriceChanges(oldPrices, next), false);
  assert.equal(getUpdatedTicketCalculation(answers('buy', 'skeleton', '3'), oldPrices, next), null);
  assert.throws(() => hasSpawnerPriceChanges(oldPrices, revised('cow', { sell3: '-1M' })), /Invalid price/);
});

test('Custom ticket amounts and non-original spawner types recalculate correctly', () => {
  const next = revised('cow', { buy64: '2M' });
  for (const amount of ['1,000', '1k', 'one thousand']) {
    const result = getUpdatedTicketCalculation(answers('Buy', 'Cow Spawner', amount), oldPrices, next);
    assert.equal(result.total, 2_000_000_000);
    assert.equal(result.taxDeduction, 0);
  }
});

const BOT = '123456789012345678';
const OWNER = '987654321098765432';
function mockTicket(id, trade, mob, amount, { service = 'buying_selling_spawners', renamed = false, oldPin = false, longHistory = false } = {}) {
  const sent = [];
  const original = {
    id: '1', author: { id: BOT }, pinned: true,
    embeds: [{ title: 'Buying/Selling Spawners', fields: [
      { name: 'Buy or Sell', value: trade },
      { name: 'Amount (Minimum 3 Spawners)', value: amount },
      { name: 'What type of spawner?', value: mob },
    ] }],
    async unpin() { throw new Error('Original ticket panel must not be unpinned'); },
  };
  let unpinned = 0;
  const prior = { id: '2', author: { id: BOT }, pinned: true,
    embeds: [{ title: 'Spawner Prices Updated', footer: { text: 'Tiger Market • Spawner Price Update' } }],
    async unpin() { unpinned++; },
  };
  const messages = new Collection([[original.id, original]]);
  if (oldPin) messages.set(prior.id, prior);
  const recent = new Collection(Array.from({ length: 100 }, (_, i) => [String(102 - i), { id: String(102 - i), author: { id: OWNER }, embeds: [] }]));
  const channel = {
    id,
    type: ChannelType.GuildText,
    name: renamed ? 'renamed-ticket' : `${mob}-${amount}-${trade}-1234`,
    topic: `Ticket owner: ${OWNER} | Ticket service: ${service}`,
    parent: { name: service === 'buying_selling_spawners' ? 'Buyer/Sellar' : 'General support' },
    messages: {
      async fetch(options) {
        if (longHistory && !options.before) return recent;
        return new Collection([...messages.entries()].reverse());
      },
    },
    async send(payload) {
      const entry = { payload, pinned: false };
      sent.push(entry);
      return { async pin() { entry.pinned = true; } };
    },
  };
  return { channel, sent, unpinned: () => unpinned };
}

test('Refresh sends one unpinned owner-only notice to affected open tickets and skips all others', async () => {
  const affected = mockTicket('a', 'sell', 'skeleton', '64', { renamed: true, oldPin: true, longHistory: true });
  const sameTier = mockTicket('b', 'sell', 'skeleton', '32');
  const oppositeSide = mockTicket('c', 'buy', 'skeleton', '64');
  const differentMob = mockTicket('d', 'sell', 'creeper', '64');
  const support = mockTicket('e', 'sell', 'skeleton', '64', { service: 'support' });
  const all = [affected, sameTier, oppositeSide, differentMob, support];
  const guild = { client: { user: { id: BOT } }, channels: { async fetch() {
    return new Collection(all.map(item => [item.channel.id, item.channel]));
  } } };
  const requests = [];
  const requestClose = async (channel, embed) => {
    requests.push(channel.id);
    return channel.send({
      content: `<@${OWNER}>`,
      embeds: [embed],
      allowedMentions: { parse: [], users: [OWNER] },
      components: [{ components: [{ customId: 'ticket_close_confirm' }, { customId: 'ticket_close_cancel' }] }],
    });
  };
  const stats = await refreshOpenSpawnerTickets(guild, oldPrices, revised('skeleton', { sell64: '10M' }), requestClose);
  assert.deepEqual(requests, ['a']);
  assert.deepEqual(stats, { updated: 1, unchanged: 3, failed: 0 });
  assert.equal(affected.sent.length, 1);
  assert.equal(affected.sent[0].pinned, false);
  // Replacement is handled atomically by the close-request service, not by
  // attempting to unpin an already-deleted message after posting.
  assert.equal(affected.unpinned(), 0);
  const payload = affected.sent[0].payload;
  assert.equal(payload.content, `<@${OWNER}>`);
  assert.deepEqual(payload.allowedMentions, { parse: [], users: [OWNER] });
  assert.match(payload.embeds[0].description, /627\.2M/);
  assert.match(payload.embeds[0].description, /If you do not wish to sell for these prices, please close the ticket\.$/);
  assert.doesNotMatch(payload.embeds[0].description, /Automatic|calculated automatically|tax has been deducted|\/closerequest/);
  assert.deepEqual(payload.components[0].components.map(button => button.customId), ['ticket_close_confirm', 'ticket_close_cancel']);
  for (const item of all.slice(1)) assert.equal(item.sent.length, 0);
});

test('Submitting identical prices does not even scan the ticket channels', async () => {
  const guild = { channels: { async fetch() { throw new Error('Should not fetch'); } } };
  assert.deepEqual(await refreshOpenSpawnerTickets(guild, oldPrices, structuredClone(oldPrices)), {
    updated: 0, unchanged: 0, failed: 0,
  });
});

test('Updated buy/sell embeds have a compact breakdown and only the closing sentence below the total', () => {
  const buy = getUpdatedTicketCalculation(answers('buy', 'skeleton', '100'), oldPrices, revised('skeleton', { buy64: '10M' }));
  const buyPanel = buildUpdatedSpawnerPriceEmbed(buy);
  assert.equal(buyPanel.title, 'Spawner Prices Updated');
  assert.match(buyPanel.description, /Total: 1B\n\nIf you do not wish to buy for these prices, please close the ticket\.$/);
  assert.doesNotMatch(buyPanel.description, /tax|automatically|closerequest/i);
  const sale = getUpdatedTicketCalculation(answers('sell', 'skeleton', '100'), oldPrices, revised('skeleton', { sell64: '8M' }));
  const sellPanel = buildUpdatedSpawnerPriceEmbed(sale);
  assert.match(sellPanel.description, /Subtotal:\*\* 800M/);
  assert.match(sellPanel.description, /2% Tax:\*\* -16M/);
  assert.match(sellPanel.description, /Total: 784M\n\nIf you do not wish to sell for these prices, please close the ticket\.$/);
  assert.equal(sellPanel.footer, undefined);
});
