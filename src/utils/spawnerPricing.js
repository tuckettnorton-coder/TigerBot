import { mergePrices } from '../commands/Utility/spawner-update.js';
import { parseAmount, formatResult } from './calculator.js';
import { getLatestUpdateData } from './updateState.js';

const LABELS = { skeleton: 'Skeleton', creeper: 'Creeper', irongolem: 'Iron Golem', zombifiedpiglin: 'Zombified Piglin', blaze: 'Blaze', cow: 'Cow', pig: 'Pig' };
const SELL_TAX_RATE = 0.02;

function deductSellTax(total) {
  const taxDeduction = Math.round(total * SELL_TAX_RATE);
  return { taxDeduction, totalAfterTax: total - taxDeduction };
}

function parsePrice(value) {
  const parsed = parseAmount(value);
  if (parsed === null || parsed < 0) throw new Error(`Invalid spawner price: ${value}`);
  return parsed;
}

const NUMBER_WORDS={zero:0,one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,eleven:11,twelve:12,thirteen:13,fourteen:14,fifteen:15,sixteen:16,seventeen:17,eighteen:18,nineteen:19,twenty:20,thirty:30,forty:40,fifty:50,sixty:60,seventy:70,eighty:80,ninety:90};
const SCALE_WORDS={hundred:100,thousand:1_000,million:1_000_000,billion:1_000_000_000};
function parseNumberWord(value){const normalized=String(value??'').toLowerCase().trim().replace(/[-,]/g,' ').replace(/\s+/g,' ');if(!normalized)return null;const words=normalized.split(' ');let total=0,current=0,saw=false;for(const word of words){if(Object.hasOwn(NUMBER_WORDS,word)){current+=NUMBER_WORDS[word];saw=true;continue;}if(word==='hundred'){if(!saw||!current)return null;current*=100;continue;}if(Object.hasOwn(SCALE_WORDS,word)){if(!saw||!current)return null;total+=current*SCALE_WORDS[word];current=0;saw=false;continue;}if(word==='and')continue;return null;}return total+current||null;}
export function parseSpawnerAmount(value){const raw=String(value??'').trim().toLowerCase();const cleaned=raw.replace(/\bspawners?\b/g,'').replace(/\s+/g,'').replace(/,/g,'');return parseAmount(cleaned)??parseNumberWord(raw);}

export async function getCurrentSpawnerPrices(client, guildId) {
  const saved = await getLatestUpdateData(client, guildId, 'spawnerPrices', null);
  return mergePrices(saved && typeof saved === 'object' ? saved : {});
}

export async function calculateSpawnerPrice({ trade, spawnerType, amount, client = null, guildId = null }) {
  const prices = await getCurrentSpawnerPrices(client, guildId);
  return calculateSpawnerPriceFromPrices({ trade, spawnerType, amount, prices });
}

// Also used to compare the exact applicable rates before and after a price update.
export function calculateSpawnerPriceFromPrices({ trade, spawnerType, amount, prices }) {
  if (!['buy', 'sell'].includes(trade)) throw new Error('Invalid buy/sell selection.');
  if (!LABELS[spawnerType]) throw new Error('Invalid spawner type.');
  const quantity = Number(amount);
  if (!Number.isFinite(quantity) || quantity < 3 || !Number.isInteger(quantity)) {
    throw new Error('Spawner quantity must be a whole number of at least 3.');
  }
  const priceSet = prices[spawnerType];
  const tier = quantity >= 64 ? '64' : '3';
  const unitPrice = parsePrice(priceSet?.[`${trade}${tier}`]);
  const total = unitPrice * quantity;
  const { taxDeduction, totalAfterTax } = trade === 'sell' ? deductSellTax(total) : { taxDeduction: 0, totalAfterTax: total };
  return { trade, spawnerType, spawnerLabel: LABELS[spawnerType], quantity, tier, unitPrice, unitPriceFormatted: formatResult(unitPrice), total, totalFormatted: formatResult(total), taxDeduction, taxDeductionFormatted: formatResult(taxDeduction), totalAfterTax, totalAfterTaxFormatted: formatResult(totalAfterTax) };
}

export function buildSpawnerCalculationMessage(result) {
  const action = result.trade === 'buy' ? 'You are buying from Tiger Market' : 'You are selling to Tiger Market';
  const lines = [
    '### 🧮 Automatic Spawner Price Calculation',
    `**${action}**`,
    `**Spawner:** ${result.spawnerLabel}`,
    `**Amount:** ${result.quantity.toLocaleString()}`,
    `**Price per spawner:** ${result.unitPriceFormatted}`,
    `**Price tier:** ${result.tier === '64' ? '64+ rate' : '3+ rate'}`,
  ];
  if (result.trade === 'sell') {
    lines.push(
      `**Cost without taxes:** ${result.totalFormatted}`,
      `**2% tax deducted:** -${result.taxDeductionFormatted}`,
      `### 💰 **Cost with taxes: ${result.totalAfterTaxFormatted}**`,
      '',
      'The 2% tax has been deducted from the selling total.',
    );
  } else {
    lines.push(`### 💰 **Total: ${result.totalFormatted}**`, '', 'This total was calculated automatically from the current prices in the spawner price system.');
  }
  return lines.join('\n');
}

export function buildSpawnerMultiCalculationMessage(results) {
  const total = results.reduce((sum, result) => sum + result.total, 0);
  const isSell = results[0]?.trade === 'sell';
  const lines = ['### 🧮 Automatic Spawner Price Calculation', `**${isSell ? 'You are selling to Tiger Market' : 'You are buying from Tiger Market'}**`, ''];
  for (const result of results) lines.push(`**${result.spawnerLabel}:** ${result.quantity.toLocaleString()} × ${result.unitPriceFormatted} = **${result.totalFormatted}**`);
  if (isSell) {
    const { taxDeduction, totalAfterTax } = deductSellTax(total);
    lines.push(
      '',
      `**Cost without taxes:** ${formatResult(total)}`,
      `**2% tax deducted:** -${formatResult(taxDeduction)}`,
      `### 💰 **Cost with taxes: ${formatResult(totalAfterTax)}**`,
      '',
      'The 2% tax has been deducted from the selling total.',
    );
  } else {
    lines.push('', `### 💰 **Grand Total: ${formatResult(total)}**`, '', 'This total was calculated automatically from the current prices in the spawner price system.');
  }
  return lines.join('\n');
}

const spawnerDrafts = new Map();
const SPAWNER_DRAFT_TTL = 15 * 60 * 1000;

export function setSpawnerDraft(userId, patch) {
  const current = spawnerDrafts.get(userId) || { entries: [] };
  const next = { ...current, ...patch, updatedAt: Date.now() };
  spawnerDrafts.set(userId, next);
  return next;
}

export function getSpawnerDraft(userId) {
  const draft = spawnerDrafts.get(userId);
  if (!draft || Date.now() - draft.updatedAt > SPAWNER_DRAFT_TTL) {
    spawnerDrafts.delete(userId);
    return null;
  }
  return draft;
}

export function clearSpawnerDraft(userId) {
  spawnerDrafts.delete(userId);
}
