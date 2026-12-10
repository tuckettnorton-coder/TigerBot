import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { createEmbed } from '../utils/embeds.js';
import { autoClaimDeadline, autoClaimRound } from './autoGiveawayClaims.js';

const rateLimits = new Map();

export function isUserRateLimited(userId, messageId, cooldownMs = 1500) {
  const key = userId + ':' + messageId;
  const now = Date.now();
  const last = rateLimits.get(key) || 0;
  if (now - last < cooldownMs) return true;
  rateLimits.set(key, now);
  return false;
}

export function recordUserInteraction(userId, messageId) {
  rateLimits.set(userId + ':' + messageId, Date.now());
}

export function selectWinners(participants = [], winnerCount = 1) {
  const pool = [...new Set(participants)].sort(() => Math.random() - 0.5);
  return pool.slice(0, Math.max(1, Math.min(Number(winnerCount) || 1, pool.length)));
}

export function formatGiveawayWinnerMessage(winnerIds = [], prize = 'Mystery Prize') {
  const winnerText = winnerIds.length
    ? winnerIds.map(id => '<@' + id + '>').join(', ')
    : 'No valid winners';
  return winnerIds.length
    ? `Congratulations **${winnerText}**! You won the **${prize}**!`
    : 'No valid winners for this giveaway.';
}

export function createGiveawayEmbed(giveaway, status = 'active', winners = []) {
  const ended = status === 'ended' || status === 'reroll';
  const ids = winners.length ? winners : (giveaway.winnerIds || []);
  const winnerText = ids.length ? ids.map(id => '<@' + id + '>').join(', ') : 'No valid winners';
  const fields = [
    { name: 'Prize', value: giveaway.prize || 'Mystery Prize', inline: true },
    { name: 'Winners', value: String(giveaway.winnerCount || 1), inline: true },
    { name: 'Entries', value: String((giveaway.participants || []).length), inline: true }
  ];
  if (!ended) fields.push({ name: 'Ends', value: '<t:' + Math.floor(new Date(giveaway.endsAt).getTime() / 1000) + ':R>', inline: false });
  else {
    const claimRound = autoClaimRound(giveaway);
    const numbered = claimRound && ids.length
      ? ids.map((id, index) => `${index + 1}. <@${id}>`).join('\n')
      : winnerText;
    fields.push({ name: 'Winner(s)', value: numbered, inline: false });
    if (claimRound && ids.length) fields.push({
      name: 'Claim your prize',
      value: `Use your numbered green Claim button below before <t:${Math.floor(autoClaimDeadline(giveaway) / 1000)}:F> (<t:${Math.floor(autoClaimDeadline(giveaway) / 1000)}:R>). Only the corresponding winner may claim.`,
      inline: false,
    });
  }
  return createEmbed({
    title: ended ? (status === 'reroll' ? 'Giveaway Rerolled' : 'Giveaway Ended') : 'Giveaway',
    description: (giveaway.description || 'Click **Enter Giveaway** below to enter!') + '\n\nMake sure to check out <#1513947221815590932> ! **Daily Giveaways have a 24-hour claim time.**',
    color: ended ? 'success' : 'primary',
    fields
  });
}

export function createGiveawayButtons(ended = false) {
  const row = new ActionRowBuilder();
  if (!ended) {
    row.addComponents(
      new ButtonBuilder().setCustomId('giveaway_join').setLabel('Enter Giveaway').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('giveaway_end').setLabel('End Giveaway').setStyle(ButtonStyle.Danger)
    );
  } else {
    row.addComponents(
      new ButtonBuilder().setCustomId('giveaway_reroll').setLabel('Reroll').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('giveaway_view').setLabel('View Winners').setStyle(ButtonStyle.Primary)
    );
  }
  return row;
}

/** Preserve the existing admin controls and add up to 20 winner-specific buttons. */
export function createEndedGiveawayRows(giveaway) {
  const rows = [createGiveawayButtons(true)];
  const round = autoClaimRound(giveaway);
  if (!round) return rows;
  const winners = (giveaway.winnerIds || []).slice(0, 20);
  for (let start = 0; start < winners.length; start += 5) {
    const row = new ActionRowBuilder();
    for (const [offset, id] of winners.slice(start, start + 5).entries()) {
      row.addComponents(new ButtonBuilder()
        .setCustomId(`auto_giveaway_claim:${id}:${round}`)
        .setLabel(winners.length === 1 ? 'Claim Giveaway' : `Claim #${start + offset + 1}`)
        .setStyle(ButtonStyle.Success));
    }
    rows.push(row);
  }
  return rows;
}
