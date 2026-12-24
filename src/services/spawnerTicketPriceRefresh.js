import { ChannelType } from 'discord.js';
import { TICKET_TYPES } from '../config/ticketTypes.js';
import { SPAWNER_PRICE_UPDATE_TITLE } from '../config/spawnerPricePanel.js';
import { parseAmount } from '../utils/calculator.js';
import { TICKET_PANEL_COLOR, getTicketOpeningFieldName } from '../utils/ticket/openingPanel.js';
import {
  parseSpawnerAmount,
  calculateSpawnerPriceFromPrices,
} from '../utils/spawnerPricing.js';

const TYPE = 'buying_selling_spawners';
const DEFINITION = TICKET_TYPES[TYPE];

function normalize(value) {
  return String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function hasSpawnerPriceChanges(previous, next) {
  let changed = false;
  for (const [spawner, rates] of Object.entries(next)) {
    for (const [field, value] of Object.entries(rates)) {
      const after = parseAmount(value);
      if (after === null || after < 0) throw new Error(`Invalid price for ${spawner} (${field}): ${value}`);
      if (parseAmount(previous?.[spawner]?.[field]) !== after) changed = true;
    }
  }
  return changed;
}

export function getUpdatedTicketCalculation(answers, previous, next) {
  const input = {
    trade: normalize(answers.buy_or_sell),
    spawnerType: normalize(answers.spawner_type).replace(/spawners?$/, ''),
    amount: parseSpawnerAmount(answers.amount),
  };
  const result = calculateSpawnerPriceFromPrices({ ...input, prices: next });
  // Compare the numeric rate that actually applies to this ticket, NOT all
  // rates for the same mob. A change to the opposite side or tier is irrelevant.
  const before = parseAmount(previous?.[input.spawnerType]?.[`${input.trade}${result.tier}`]);
  return before === result.unitPrice ? null : result;
}

function isSpawnerTicket(channel) {
  if (channel?.type !== ChannelType.GuildText || typeof channel.send !== 'function') return false;
  const explicitType = String(channel.topic || '').match(/\| Ticket service:\s*([a-z_]+)/)?.[1];
  if (explicitType) return explicitType === TYPE;
  return (DEFINITION.categoryId && channel.parentId === DEFINITION.categoryId) ||
    String(channel.parent?.name || '').toLowerCase() === DEFINITION.categoryName.toLowerCase();
}

function readTicketAnswers(embed) {
  if (embed?.title !== DEFINITION.label) return null;
  const field = (id) => {
    const definition = DEFINITION.form.find(item => item.id === id);
    if (!definition) return undefined;
    const labels = [definition.label, getTicketOpeningFieldName(definition)].map(normalize);
    const direct = embed.fields?.find(item => labels.includes(normalize(item.name)))?.value;
    if (direct) return direct;
    // New long/compact opening panels store short answers in two inline
    // fields. Parse only the bot's labeled lines in those recognized columns,
    // never arbitrary descriptions or user-supplied long answer fields.
    for (const column of embed.fields || []) {
      if (!['Ticket Details', 'More Details'].includes(column.name)) continue;
      for (const line of String(column.value || '').split(/\r?\n/)) {
        const match = line.match(/^\*\*([^*]+):\*\*\s+(.+)$/);
        if (match && labels.includes(normalize(match[1]))) return match[2].trim();
      }
    }
    return undefined;
  };
  const answers = {
    buy_or_sell: field('buy_or_sell'),
    spawner_type: field('spawner_type'),
    amount: field('amount'),
  };
  return Object.values(answers).every(Boolean) ? answers : null;
}

export function buildUpdatedSpawnerPriceEmbed(result) {
  const sell = result.trade === 'sell';
  return {
    title: SPAWNER_PRICE_UPDATE_TITLE,
    color: TICKET_PANEL_COLOR,
    description: [
      `**Spawner:** ${result.spawnerLabel}`,
      `**Amount:** ${result.quantity.toLocaleString()}`,
      `**Price per spawner:** ${result.unitPriceFormatted}`,
      ...(sell ? [
        `**Subtotal:** ${result.totalFormatted}`,
        `**2% Tax:** -${result.taxDeductionFormatted}`,
      ] : []),
      `### 💰 Total: ${sell ? result.totalAfterTaxFormatted : result.totalFormatted}`,
      '',
      `If you do not wish to ${sell ? 'sell' : 'buy'} for these prices, please close the ticket.`,
    ].join('\n'),
  };
}

async function requestPriceClose(channel, embed) {
  const { requestSpawnerPriceClose } = await import('./ticketService.js');
  return requestSpawnerPriceClose(channel, embed);
}

async function findOriginalTicketPanel(channel, botId) {
  let before;
  // Never infer quantity from a channel name (staff can rename tickets).
  // Walk the history so this works on pre-existing and very busy tickets too.
  while (true) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}), cache: false });
    for (const message of batch.values()) {
      if (message.author?.id !== botId) continue;
      for (const embed of message.embeds || []) {
        const answers = readTicketAnswers(embed);
        if (answers) return answers;
      }
    }
    if (batch.size < 100) return null;
    before = batch.last().id;
  }
}

export async function refreshOpenSpawnerTickets(guild, previous, next, requestClose = requestPriceClose) {
  const stats = { updated: 0, unchanged: 0, skippedClosing: 0, failed: 0 };
  if (!hasSpawnerPriceChanges(previous, next)) return stats;
  let channels;
  try {
    channels = await guild.channels.fetch();
  } catch (error) {
    console.warn('Could not list open spawner tickets:', error);
    stats.failed += 1;
    return stats;
  }

  for (const channel of channels.values()) {
    if (!isSpawnerTicket(channel)) continue;
    try {
      const original = await findOriginalTicketPanel(channel, guild.client.user.id);
      if (!original) throw new Error('Original spawner ticket panel not found');
      const result = getUpdatedTicketCalculation(original, previous, next);
      if (!result) {
        stats.unchanged += 1;
        continue;
      }
      // The new quote is itself the close request: one ping, one panel, and
      // the normal persistent 24-hour timer with Confirm/Cancel controls.
      const posted = await requestClose(channel, buildUpdatedSpawnerPriceEmbed(result));
      if (posted === null) {
        stats.skippedClosing += 1;
        continue;
      }
      stats.updated += 1;
    } catch (error) {
      stats.failed += 1;
      console.warn(`Could not refresh spawner ticket ${channel.id}:`, error);
    }
  }
  return stats;
}

export function formatSpawnerRefreshSummary(stats) {
  return `\n✅ Open tickets updated: **${stats.updated}**.` +
    (stats.skippedClosing ? `\n⏭️ Tickets skipped (pending close request): **${stats.skippedClosing}**.` : '') +
    (stats.failed ? `\n⚠️ ${stats.failed} ticket refresh error(s). Check the bot console for details.` : '');
}
