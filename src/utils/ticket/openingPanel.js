// Shared visual style for the first panel in each Tiger Market ticket.
export const TICKET_PANEL_COLOR = 0xF5C542;

const SHORT_LABELS = {
  ign: 'IGN',
  buy_or_sell: 'Trade',
  amount: 'Quantity',
  spawner_type: 'Spawner',
  issue: 'Issue',
  bot_name: 'Bot',
  features: 'Requirements',
  notes: 'Additional Details',
  hosted_by: 'Giveaway Host',
  win_amount: 'Prize',
  win_ss: 'Proof of Win',
  which_staff: 'Staff Member',
  what_happened: 'Report',
  support_topic: 'Issue',
  extra: 'Additional Details',
  inventory_amount: 'Inventory Boxes',
  hotbar_amount: 'Hotbar Boxes',
  total_shulkers: 'Total Boxes',
  primary_type: 'Primary Type',
  include_inventory: 'Inventory',
  include_hotbar: 'Hotbar',
  area_size: 'Area Size',
  has_area: 'Area Ready',
  good_chords: 'Good Coords',
  region: 'Region',
  what_built: 'Build Details',
  is_farm: 'Farm',
  price_value: 'Daily Farm Earnings',
  schematic: 'Schematic',
  area_dug: 'Area Dug',
  digging_requested: 'Digging Requested',
  digging_area_size: 'Digging Area',
  good_coords: 'Good Coords',
  your_ign: 'Your IGN',
  person_ign: 'Other IGN',
  sponsor_amount: 'Sponsorship Amount',
};
const LONG_FIELDS = new Set(['issue', 'features', 'notes', 'what_happened', 'support_topic', 'extra', 'what_built']);
const SPAWNER_LABELS = {
  skeleton: 'Skeleton', creeper: 'Creeper', irongolem: 'Iron Golem',
  zombifiedpiglin: 'Zombified Piglin', blaze: 'Blaze', cow: 'Cow', pig: 'Pig',
};

export function getTicketOpeningFieldName(field) {
  return SHORT_LABELS[field.id] || field.label;
}

export function ticketPanelField(name, value, inline = true) {
  return { name, value: String(value).slice(0, 1024), inline };
}

function totalField(name, value) {
  return ticketPanelField(name, `**${value}**`, false);
}

function displayAnswer(id, raw) {
  const value = String(raw).trim();
  if (id === 'buy_or_sell') return value.toLowerCase() === 'buy' ? 'Buy' : value.toLowerCase() === 'sell' ? 'Sell' : value;
  if (id === 'spawner_type') return SPAWNER_LABELS[value.toLowerCase().replace(/[^a-z0-9]/g, '')] || value;
  return value;
}

export function buildTicketOpeningEmbed({ ticket, code, answers = {}, panelFields = [] }) {
  const fields = [ticketPanelField('Ticket Code', `\`${code}\``)];
  for (const field of ticket.form || []) {
    const raw = answers[field.id];
    if (raw == null || !String(raw).trim() || String(raw).trim() === '—') continue;
    const value = displayAnswer(field.id, raw);
    const inline = field.style !== 'paragraph' && !LONG_FIELDS.has(field.id) && value.length <= 40 && !value.includes('\n');
    fields.push(ticketPanelField(getTicketOpeningFieldName(field), value, inline));
  }
  if (answers.schematic_url) {
    const label = String(answers.schematic_name || 'schematic').replace(/[\[\]]/g, '').slice(0, 900);
    fields.push(ticketPanelField('Schematic File', `[Download ${label}](${answers.schematic_url})`, false));
  }
  fields.push(...panelFields);
  // Native embed fields render bold labels without unsupported Markdown
  // headings, while a single gold accent applies to every ticket category.
  return { title: ticket.label, color: TICKET_PANEL_COLOR, fields };
}

export function spawnerOpeningPriceFields(result) {
  const sell = result.trade === 'sell';
  return [
    ticketPanelField('Price per Spawner', result.unitPriceFormatted),
    ticketPanelField('Price Tier', result.tier === '64' ? '64+ rate' : '3+ rate'),
    ...(sell ? [
      ticketPanelField('Subtotal', result.totalFormatted),
      ticketPanelField('2% Tax', `-${result.taxDeductionFormatted}`),
    ] : []),
    totalField(sell ? 'Total (After Tax)' : 'Total', sell ? result.totalAfterTaxFormatted : result.totalFormatted),
  ];
}

export function buildingOpeningPriceFields(result, formatResult) {
  return [
    ...(result.isFarm ? [ticketPanelField('Build Rate', `${result.days} × daily earnings`)] : [
      ticketPanelField('AH Value', formatResult(result.ahValue)),
      ticketPanelField('Added per 5M', formatResult(result.surchargeRate)),
      ticketPanelField('5M Blocks Charged', result.steps),
      ticketPanelField('Build Fee', formatResult(result.surcharge)),
    ]),
    totalField('Building Total', result.totalFormatted),
  ];
}

export function diggingOpeningPriceFields(result) {
  return [
    ticketPanelField('Total Blocks', result.blocks.toLocaleString('en-US')),
    ticketPanelField('Price per Block', result.perBlockFormatted),
    ...(result.goodCoords || result.customRegion ? [ticketPanelField('Block Cost', result.blockCostFormatted)] : []),
    ...(result.goodCoords ? [ticketPanelField('Good Coords Fee', result.goodCoordsFeeFormatted)] : []),
    ...(result.customRegion ? [ticketPanelField('Region Fee', result.customRegionFeeFormatted)] : []),
    totalField('Digging Total', result.totalFormatted),
  ];
}

export function middlemanOpeningPriceFields(result, mode) {
  return mode === 'spawner' ? [
    ticketPanelField('Trade', result.trade === 'buy' ? 'Buy' : 'Sell'),
    ticketPanelField('Spawner', result.spawnerLabel),
    ticketPanelField('Quantity', result.quantity.toLocaleString('en-US')),
    ticketPanelField('Price per Spawner', result.unitPriceFormatted),
    ticketPanelField('Price Tier', result.tier === '64' ? '64+ rate' : '3+ rate'),
    ticketPanelField('Trade Value', result.tradeValueFormatted),
    ticketPanelField('Fee per Spawner', result.feePerSpawner.toLocaleString('en-US')),
    totalField('Middleman Fee', result.middlemanFeeFormatted),
  ] : [
    ticketPanelField('Trade Value', result.valueFormatted),
    ticketPanelField('Middleman Rate', `${result.percent}%`),
    totalField('Middleman Fee', result.middlemanFeeFormatted),
  ];
}
