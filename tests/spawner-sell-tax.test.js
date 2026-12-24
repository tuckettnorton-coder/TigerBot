import { ChannelType, Collection, EmbedBuilder } from 'discord.js';
import { TICKET_TYPES } from '../src/config/ticketTypes.js';
import { buildTicketOpeningEmbed, TICKET_PANEL_COLOR, getTicketOpeningFieldName, spawnerOpeningPriceFields, buildingOpeningPriceFields, diggingOpeningPriceFields, middlemanOpeningPriceFields } from '../src/utils/ticket/openingPanel.js';
import { loadPrices } from '../src/commands/Utility/spawner-update.js';
import {
  getUpdatedTicketCalculation,
  buildUpdatedSpawnerPriceEmbed,
  hasSpawnerPriceChanges,
  refreshOpenSpawnerTickets,
  formatSpawnerRefreshSummary,
} from '../src/services/spawnerTicketPriceRefresh.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateSpawnerPrice, calculateSpawnerPriceFromPrices, buildSpawnerCalculationMessage, buildSpawnerMultiCalculationMessage } from '../src/utils/spawnerPricing.js';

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
function mockTicket(id, trade, mob, amount, { service = 'buying_selling_spawners', renamed = false, oldPin = false, longHistory = false, compact = false, grouped = false } = {}) {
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
  if (compact || grouped) {
    const calculation = calculateSpawnerPriceFromPrices({ trade, spawnerType: mob, amount: Number(amount), prices: oldPrices });
    original.embeds = [buildTicketOpeningEmbed({
      ticket: TICKET_TYPES.buying_selling_spawners, code: '1234',
      ...(grouped ? { typeId: 'buying_selling_spawners', panelFields: spawnerOpeningPriceFields(calculation) } : {}),
      answers: { ign: 'Player', buy_or_sell: trade, spawner_type: mob, amount },
    })];
  }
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
  assert.deepEqual(stats, { updated: 1, unchanged: 3, skippedClosing: 0, failed: 0 });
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

test('Price refresh counts already-closing tickets as skipped, not posted or failed', async () => {
  const closing = mockTicket('closing', 'buy', 'skeleton', '3');
  const open = mockTicket('open', 'buy', 'skeleton', '3');
  const guild = { client: { user: { id: BOT } }, channels: { fetch: async () =>
    new Collection([closing, open].map(item => [item.channel.id, item.channel])) } };
  const stats = await refreshOpenSpawnerTickets(guild, oldPrices, revised('skeleton', { buy3: '16.5M' }), async (channel, panel) => {
    if (channel.id === 'closing') return null;
    return channel.send({ embeds: [panel] });
  });
  assert.deepEqual(stats, { updated: 1, unchanged: 0, skippedClosing: 1, failed: 0 });
  assert.equal(closing.sent.length, 0);
  assert.equal(open.sent.length, 1);
  assert.match(formatSpawnerRefreshSummary(stats), /Tickets skipped \(pending close request\): \*\*1\*\*/);
});

test('Submitting identical prices does not even scan the ticket channels', async () => {
  const guild = { channels: { async fetch() { throw new Error('Should not fetch'); } } };
  assert.deepEqual(await refreshOpenSpawnerTickets(guild, oldPrices, structuredClone(oldPrices)), {
    updated: 0, unchanged: 0, skippedClosing: 0, failed: 0,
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


test('Every Tiger Market ticket category uses a gold opening panel and preserves its submitted details', () => {
  for (const [id, ticket] of Object.entries(TICKET_TYPES)) {
    const answers = Object.fromEntries((ticket.form || []).map(field => [field.id, `Sample ${field.id}`]));
    const embed = buildTicketOpeningEmbed({ ticket, code: '5933', answers });
    const payload = EmbedBuilder.from(embed).toJSON();
    assert.equal(payload.color, TICKET_PANEL_COLOR, id);
    assert.equal(payload.title, ticket.label, id);
    assert.equal(payload.footer, undefined, id);
    assert.equal(payload.fields[0].value, '`5933`', id);
    assert.equal(payload.fields.length, (ticket.form || []).length + 1, id);
    for (const field of ticket.form || []) {
      assert.ok(payload.fields.some(f => f.name === getTicketOpeningFieldName(field) && f.value === answers[field.id]), `${id}: ${field.id}`);
    }
  }
});

test('The opening spawner panel matches the compact example and keeps the tax breakdown', () => {
  const ticket = TICKET_TYPES.buying_selling_spawners;
  const answers = { ign: 'ExamplePlayer', buy_or_sell: 'buy', spawner_type: 'skeleton', amount: '3' };
  const prices = revised('skeleton', { buy3: '16.5M', sell3: '16.5M' });
  const quote = calculateSpawnerPriceFromPrices({ trade: 'buy', spawnerType: 'skeleton', amount: 3, prices });
  const embed = buildTicketOpeningEmbed({ ticket, code: '5933', answers, panelFields: spawnerOpeningPriceFields(quote) });
  const fields = Object.fromEntries(embed.fields.map(f => [f.name, f.value]));
  assert.deepEqual(fields, {
    'Ticket Code': '`5933`', IGN: 'ExamplePlayer', Trade: 'Buy', Quantity: '3',
    Spawner: 'Skeleton', 'Price per Spawner': '16.5M', 'Price Tier': '3+ rate', Total: '**49.5M**',
  });
  assert.equal(embed.fields.at(-1).inline, false);
  assert.ok(embed.fields.slice(0, -1).every(f => f.inline));
  assert.doesNotMatch(JSON.stringify(embed), /###|automatic|calculated from/i);
  const sale = calculateSpawnerPriceFromPrices({ trade: 'sell', spawnerType: 'skeleton', amount: 3, prices });
  const sellFields = Object.fromEntries(spawnerOpeningPriceFields(sale).map(f => [f.name, f.value]));
  assert.equal(sellFields.Subtotal, '49.5M');
  assert.equal(sellFields['2% Tax'], '-990K');
  assert.equal(sellFields['Total (After Tax)'], '**48.51M**');
});

test('Long ticket descriptions stay full-width; optional blanks and irrelevant answers are omitted', () => {
  const panel = buildTicketOpeningEmbed({
    ticket: TICKET_TYPES.building_services, code: '1234',
    answers: { what_built: 'Custom base', is_farm: 'No', price_value: '—', ign: 'Player', schematic_url: 'https://example.com/build.litematic', schematic_name: 'build.litematic' },
  });
  assert.equal(panel.fields.find(f => f.name === 'Build Details').inline, false);
  assert.equal(panel.fields.some(f => f.name === 'Daily Farm Earnings'), false);
  assert.equal(panel.fields.find(f => f.name === 'Schematic File').value, '[Download build.litematic](https://example.com/build.litematic)');
  assert.equal(buildTicketOpeningEmbed({ ticket: TICKET_TYPES.support, code: '1234', answers: { support_topic: 'Help', extra: '' } }).fields.length, 2);
});

test('Building, digging, and middleman closing totals preserve amounts without duplicate calculation headings', () => {
  const farm = buildingOpeningPriceFields({ isFarm: true, days: 2, totalFormatted: '200M' });
  assert.deepEqual(farm.map(f => f.value), ['2 × daily earnings', '**200M**']);
  const dig = diggingOpeningPriceFields({ blocks: 1000, perBlockFormatted: '$850', blockCostFormatted: '$850K', goodCoords: true, goodCoordsFeeFormatted: '$2M', customRegion: false, totalFormatted: '$2.85M' });
  assert.ok(dig.some(f => f.name === 'Good Coords Fee' && f.value === '$2M'));
  assert.equal(dig.at(-1).value, '**$2.85M**');
  const middleman = middlemanOpeningPriceFields({ valueFormatted: '100M', percent: 10, middlemanFeeFormatted: '10M' }, 'other');
  assert.equal(middleman.at(-1).value, '**10M**');
  assert.doesNotMatch(JSON.stringify([farm, dig, middleman]), /###|automatic/i);
});

test('Price updates still recognize newly styled ticket panels as well as legacy ones', async () => {
  const legacy = mockTicket('legacy', 'buy', 'skeleton', '3');
  const compact = mockTicket('compact', 'buy', 'skeleton', '3', { compact: true });
  const grouped = mockTicket('grouped', 'buy', 'skeleton', '3', { grouped: true });
  const unaffected = mockTicket('unaffected', 'sell', 'skeleton', '3', { grouped: true });
  const guild = { client: { user: { id: BOT } }, channels: { fetch: async () => new Collection([legacy, compact, grouped, unaffected].map(item => [item.channel.id, item.channel])) } };
  const updates = [];
  const stats = await refreshOpenSpawnerTickets(guild, oldPrices, revised('skeleton', { buy3: '16.5M' }), async (channel, panel) => updates.push([channel.id, panel.description]));
  assert.deepEqual(stats, { updated: 3, unchanged: 1, skippedClosing: 0, failed: 0 });
  assert.deepEqual(updates.map(([id]) => id), ['legacy', 'compact', 'grouped']);
  assert.equal(updates[0][1], updates[1][1]);
  assert.equal(updates[1][1], updates[2][1]);
  assert.match(updates[1][1], /49\.5M/);
});

test('Long building tickets split all short questions and pricing into two balanced columns', () => {
  const ticket = TICKET_TYPES.building_services;
  const answers = {
    what_built: 'Gold farm with a large storage room', is_farm: 'Yes', price_value: '100M',
    schematic: 'Yes', schematic_url: 'https://example.com/farm.litematic', schematic_name: 'farm.litematic',
    area_dug: 'No', digging_requested: 'Yes', digging_area_size: '100 × 10 × 10',
    good_coords: 'Yes', region: 'Ocean', ign: 'ExamplePlayer',
  };
  const panelFields = [
    ...buildingOpeningPriceFields({ isFarm: true, days: 2, totalFormatted: '200M' }),
    ...diggingOpeningPriceFields({
      blocks: 10000, perBlockFormatted: '$850', blockCostFormatted: '$8.5M',
      goodCoords: true, goodCoordsFeeFormatted: '$2M', customRegion: true,
      customRegionFeeFormatted: '$3M', totalFormatted: '$13.5M',
    }),
    { name: 'Combined Total', value: '**213.5M**', inline: false },
  ];
  const normal = buildTicketOpeningEmbed({ ticket, code: '1234', answers, panelFields });
  const compact = EmbedBuilder.from(buildTicketOpeningEmbed({ ticket, typeId: 'building_services', code: '1234', answers, panelFields })).toJSON();
  const columns = compact.fields.filter(field => field.inline);
  assert.equal(columns.length, 2);
  assert.equal(compact.fields.findIndex(field => field.inline) + 1, compact.fields.findLastIndex(field => field.inline));
  assert.ok(compact.fields.length < normal.fields.length);
  for (const field of normal.fields) {
    if (field.inline) assert.ok(columns.some(col => col.value.includes(`**${field.name}:** ${field.value}`)), field.name);
    else assert.ok(compact.fields.some(item => item.name === field.name && item.value === field.value && !item.inline), field.name);
  }
  assert.match(columns[0].value, /Ticket Code.*1234/);
  assert.match(columns[0].value, /IGN.*ExamplePlayer/);
  assert.match(columns[1].value, /Region.*Ocean/);
  assert.equal(compact.fields.at(-1).name, 'Combined Total');
  assert.equal(compact.fields.at(-1).value, '**213.5M**');
  assert.ok(Math.abs(columns[0].value.split('\n').length - columns[1].value.split('\n').length) <= 1);
});

test('Digging panels switch to two columns only when enough options are selected', () => {
  const ticket = TICKET_TYPES.digging_services;
  const basic = { ign: 'Player', area_size: '10 × 10 × 10', has_area: 'Yes', good_chords: '—', region: '—' };
  const simplePrice = diggingOpeningPriceFields({
    blocks: 1000, perBlockFormatted: '$850', blockCostFormatted: '$850K',
    goodCoords: false, customRegion: false, totalFormatted: '$850K',
  });
  const simple = buildTicketOpeningEmbed({ ticket, typeId: 'digging_services', code: '1234', answers: basic, panelFields: simplePrice });
  assert.ok(simple.fields.some(field => field.name === 'Area Size'));
  assert.equal(simple.fields.some(field => field.name === 'More Details'), false);

  const detailed = { ...basic, has_area: 'No', good_chords: 'Yes', region: 'Ocean' };
  const detailedPrice = diggingOpeningPriceFields({
    blocks: 1000, perBlockFormatted: '$850', blockCostFormatted: '$850K',
    goodCoords: true, goodCoordsFeeFormatted: '$2M', customRegion: true,
    customRegionFeeFormatted: '$3M', totalFormatted: '$5.85M',
  });
  const normal = buildTicketOpeningEmbed({ ticket, code: '1234', answers: detailed, panelFields: detailedPrice });
  const compact = EmbedBuilder.from(buildTicketOpeningEmbed({ ticket, typeId: 'digging_services', code: '1234', answers: detailed, panelFields: detailedPrice })).toJSON();
  const columns = compact.fields.filter(field => field.inline);
  assert.equal(columns.length, 2);
  for (const field of normal.fields.filter(field => field.inline)) {
    assert.ok(columns.some(col => col.value.includes(`**${field.name}:** ${field.value}`)), field.name);
  }
  assert.deepEqual(compact.fields.at(-1), { name: 'Digging Total', value: '**$5.85M**', inline: false });
  assert.ok(compact.fields.length < normal.fields.length);
});

test('Compact formatting leaves long answers intact and never changes other ticket types', () => {
  const ticket = TICKET_TYPES.building_services;
  const answers = { what_built: 'Detailed build notes '.repeat(30), is_farm: 'Yes', price_value: '100M',
    schematic: 'No', area_dug: 'No', digging_requested: 'Yes', digging_area_size: '100 x 10 x 10',
    good_coords: 'Yes', region: 'Ocean', ign: 'Player',
  };
  const panel = buildTicketOpeningEmbed({ ticket, typeId: 'building_services', code: '1234', answers });
  assert.equal(panel.fields.find(f => f.name === 'Build Details').value, answers.what_built.trim());
  assert.equal(panel.fields.find(f => f.name === 'Build Details').inline, false);
  const huge = Array.from({ length: 3 }, (_, i) => ({ name: `Long field ${i}`, value: 'x'.repeat(1024), inline: true }));
  const fallback = buildTicketOpeningEmbed({ ticket, typeId: 'building_services', code: '1234', answers, panelFields: huge });
  assert.equal(fallback.fields.some(f => f.name === 'More Details'), false);
  assert.ok(fallback.fields.some(f => f.name === 'Long field 0' && f.value.length === 1024));
  const support = TICKET_TYPES.support;
  const options = { ticket: support, code: '1234', answers: { support_topic: 'Help', extra: 'More details' }, panelFields: huge };
  assert.deepEqual(buildTicketOpeningEmbed({ ...options, typeId: 'support' }), buildTicketOpeningEmbed(options));
});

test('Buy and sell spawner opening panels use exactly two compact columns, retaining all values and full-width totals', () => {
  const ticket = TICKET_TYPES.buying_selling_spawners;
  const prices = revised('skeleton', { buy3: '16.5M', sell3: '16.5M' });
  for (const trade of ['buy', 'sell']) {
    const calculation = calculateSpawnerPriceFromPrices({ trade, spawnerType: 'skeleton', amount: 3, prices });
    const opts = { ticket, code: '5933', answers: { ign: 'Player', buy_or_sell: trade, spawner_type: 'skeleton', amount: '3' }, panelFields: spawnerOpeningPriceFields(calculation) };
    const ordinary = buildTicketOpeningEmbed(opts);
    const grouped = EmbedBuilder.from(buildTicketOpeningEmbed({ ...opts, typeId: 'buying_selling_spawners' })).toJSON();
    assert.equal(grouped.fields.length, 3);
    const columns = grouped.fields.filter(field => field.inline);
    assert.equal(columns.length, 2);
    for (const field of ordinary.fields.filter(field => field.inline)) {
      assert.ok(columns.some(column => column.value.includes(`**${field.name}:** ${field.value}`)), field.name);
    }
    assert.deepEqual(grouped.fields.at(-1), ordinary.fields.at(-1));
    assert.equal(grouped.fields.at(-1).value, trade === 'sell' ? '**48.51M**' : '**49.5M**');
  }
});
