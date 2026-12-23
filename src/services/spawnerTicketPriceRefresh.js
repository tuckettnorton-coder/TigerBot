import { ChannelType } from 'discord.js';
import { TICKET_TYPES } from '../config/ticketTypes.js';
import { parseAmount } from '../utils/calculator.js';
import {
  parseSpawnerAmount,
  calculateSpawnerPriceFromPrices,
  buildSpawnerCalculationMessage,
} from '../utils/spawnerPricing.js';

const TYPE = 'buying_selling_spawners';
const DEFINITION = TICKET_TYPES[TYPE];
const UPDATE_TITLE = 'Spawner Prices Updated';
const UPDATE_FOOTER = 'Tiger Market • Spawner Price Update';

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
    const label = DEFINITION.form.find(item => item.id === id)?.label;
    return embed.fields?.find(item => normalize(item.name) === normalize(label))?.value;
  };
  const answers = {
    buy_or_sell: field('buy_or_sell'),
    spawner_type: field('spawner_type'),
    amount: field('amount'),
  };
  return Object.values(answers).every(Boolean) ? answers : null;
}

function isUpdatePanel(message) {
  return message.embeds?.some(embed => embed.title === UPDATE_TITLE && embed.footer?.text === UPDATE_FOOTER);
}

async function findOriginalTicketPanel(channel, botId) {
  const previousPinnedUpdates = [];
  let before;
  // Never infer quantity from a channel name (staff can rename tickets).
  // Walk the history so this works on pre-existing and very busy tickets too.
  while (true) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}), cache: false });
    for (const message of batch.values()) {
      if (message.author?.id !== botId) continue;
      if (message.pinned && isUpdatePanel(message)) previousPinnedUpdates.push(message);
      for (const embed of message.embeds || []) {
        const answers = readTicketAnswers(embed);
        if (answers) return { answers, previousPinnedUpdates };
      }
    }
    if (batch.size < 100) return null;
    before = batch.last().id;
  }
}

export async function refreshOpenSpawnerTickets(guild, previous, next) {
  const stats = { updated: 0, unchanged: 0, failed: 0 };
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
      const result = getUpdatedTicketCalculation(original.answers, previous, next);
      if (!result) {
        stats.unchanged += 1;
        continue;
      }
      // The topic records the original creator even when additional members
      // or staff have been added to the private channel.
      let ownerId = String(channel.topic || '').match(/Ticket owner:\s*(\d{17,20})\b/)?.[1];
      if (!ownerId) {
        const { getTicketOwner } = await import('./transcriptStore.js');
        ownerId = await getTicketOwner(channel.id);
      }
      if (!ownerId) throw new Error('Original ticket owner not found');
      const update = await channel.send({
        content: `<@${ownerId}>`,
        embeds: [{
          title: UPDATE_TITLE,
          color: 0xf0a020,
          description: [
            'Spawner prices have just been updated. Your new price is shown below and replaces the previous quote.',
            buildSpawnerCalculationMessage(result),
            'If you do not wish to buy or sell at these prices, please ask staff to send a close request using `/closerequest`.',
          ].join('\n\n'),
          footer: { text: UPDATE_FOOTER },
          timestamp: new Date().toISOString(),
        }],
        allowedMentions: { parse: [], users: [ownerId] },
      });
      await update.pin('TigerBot: latest spawner ticket price');
      // Keep the old notices in the transcript, but only pin the latest quote.
      // Never unpin the original ticket/control panel or unrelated messages.
      for (const old of original.previousPinnedUpdates) {
        await old.unpin('TigerBot: superseded spawner ticket price');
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
  return `\n📌 Open tickets updated and pinned: **${stats.updated}**.` +
    (stats.failed ? `\n⚠️ ${stats.failed} ticket refresh error(s). Check the bot console for details.` : '');
}
