import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import { randomInt } from 'node:crypto';
import { autoClaimRound } from './autoGiveawayClaims.js';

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
  const pool = [...new Set(participants)];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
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

export const defaultStyle = { color: 0x5865f2, emoji: '🎉' };
export async function giveawayStyle(client, guildId) {
  return { ...defaultStyle, ...await client.db.get('giveaway-style:' + guildId) };
}

export function createGiveawayEmbed(g, status = 'active', winners = []) {
  const ended = status !== 'active';
  const end = Date.parse((ended && g.endedAt) || g.endsAt);
  const t = Math.floor(end / 1000);
  const ids = winners.length ? winners : g.winnerIds || [];
  const result = ids.map(id => '<@' + id + '>').join(', ') || 'No valid entries';
  const description = g.description === 'Click **Enter Giveaway** below to enter!' ? '' : g.description;
  const lines = [
    (ended ? 'Ended' : 'Ends') + ': <t:' + t + ':R> (<t:' + t + ':f>)',
    'Hosted by: ' + (g.hostId ? '<@' + g.hostId + '>' : g.autoGiveawayId ? 'TigerBot' : 'Unknown'),
    'Entries: **' + (g.participants?.length || 0) + '**',
    'Winners: ' + (ended ? result : '**' + g.winnerCount + '**'),
  ];
  return new EmbedBuilder().setTitle((g.prize || 'Giveaway').slice(0, 256))
    .setColor(ended ? 0x2f3136 : g.style?.color ?? defaultStyle.color)
    .setDescription((description ? description.slice(0, 2400) + '\n\n' : '') + lines.join('\n'))
    .setTimestamp(end);
}

export function createGiveawayButtons(ended = false, g = {}) {
  const button = new ButtonBuilder();
  if (ended) {
    button.setCustomId('giveaway_view').setLabel('Giveaway Summary').setStyle(ButtonStyle.Secondary);
  } else {
    button.setCustomId('giveaway_join').setStyle(ButtonStyle.Primary);
    const input = g.style?.emoji || defaultStyle.emoji;
    const first = [...new Intl.Segmenter().segment(input)][0].segment;
    const emoji = input.match(/^<a?:\w+:\d+>/)?.[0] ||
      (/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(first) ? first : '');
    if (emoji) button.setEmoji(emoji);
    const label = input.slice(emoji.length).trim();
    if (label) button.setLabel(label);
  }
  return new ActionRowBuilder().addComponents(button);
}

/** Winner-specific buttons belong only to the separate result announcement. */
export function createAutoClaimRows(giveaway) {
  const rows = [];
  const round = autoClaimRound(giveaway);
  if (!round) return rows;
  const winners = (giveaway.winnerIds || []).slice(0, 20);
  for (let start = 0; start < winners.length; start += 5) {
    const row = new ActionRowBuilder();
    for (const [offset, id] of winners.slice(start, start + 5).entries()) {
      row.addComponents(new ButtonBuilder()
        .setCustomId(`auto_giveaway_claim:${giveaway.messageId}:${id}:${round}`)
        .setLabel(winners.length === 1 ? 'Claim Giveaway' : `Claim #${start + offset + 1}`)
        .setStyle(ButtonStyle.Success));
    }
    rows.push(row);
  }
  return rows;
}

export function createGiveawayWinnerAnnouncement(giveaway) {
  const winners = giveaway.winnerIds || [];
  const content = formatGiveawayWinnerMessage(winners, giveaway.prize?.slice(0, 256));
  const components = createAutoClaimRows(giveaway);
  if (!components.length) return { content, allowedMentions: { parse: [], users: winners } };
  return {
    content: content + '\nClaim within 24 hours using your button below.',
    components,
    allowedMentions: { users: winners },
  };
}
