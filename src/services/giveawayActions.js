import { MessageFlags } from 'discord.js';
import { Mutex } from '../utils/mutex.js';
import { getGuildGiveaways, removeGiveaway, saveGiveaway } from '../utils/giveaways.js';
import { createGiveawayButtons, createGiveawayEmbed, createGiveawayWinnerAnnouncement, giveawayStyle, selectWinners } from './giveawayService.js';
import { openAutoClaimWindow } from './autoGiveawayClaims.js';

export function durationMs(input) {
  const text = String(input).trim().toLowerCase();
  const units = { s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 };
  const part = /(\d+)\s*(s(?:ec(?:ond)?s?)?|m(?:in(?:ute)?s?)?|hours?|hrs?|h|days?|d|weeks?|w)\s*/gy;
  let ms = 0, at = 0;
  if (/^\d+$/.test(text)) return durationMs(text + 's');
  while (at < text.length) {
    const match = part.exec(text);
    if (!match) return 0;
    ms += Number(match[1]) * units[match[2][0]];
    at = part.lastIndex;
  }
  return Number.isSafeInteger(ms) && ms + Date.now() < 8640000000000000 ? ms : 0;
}

export async function creditHost(client, g) {
  const guild = client.guilds.cache.get(g.guildId);
  if (guild && g.hostId) await client.teamStats?.record(guild, g.hostId, 'giveaway', g.messageId);
}

export async function startGiveaway(i, { duration, winners, prize, description, channel = i.channel }) {
  const ms = durationMs(duration);
  const winnerCount = Number(winners);
  const flags = MessageFlags.Ephemeral;
  if (!ms || !Number.isInteger(winnerCount) || winnerCount < 1 || winnerCount > 50 || !prize?.trim() || prize.length > 256) {
    return i.reply({ flags, content: 'Enter a duration like 30m, 1–50 winners and a prize up to 256 characters.' });
  }
  if (!channel?.send || channel.guildId !== i.guildId) return i.reply({ flags, content: 'Choose a text channel on this server.' });
  await i.deferReply({ flags });
  const g = {
    id: 'gw-' + i.id, guildId: i.guildId, channelId: channel.id, hostId: i.user.id,
    prize: prize.trim(), description: description?.trim() || '', winnerCount, participants: [], winnerIds: [],
    style: await giveawayStyle(i.client, i.guildId), ended: false,
    startedAt: new Date().toISOString(), endsAt: new Date(Date.now() + ms).toISOString(),
  };
  const message = await channel.send({
    embeds: [createGiveawayEmbed(g)], components: [createGiveawayButtons(false, g)],
    allowedMentions: { parse: [] }, nonce: i.id, enforceNonce: true,
  });
  g.messageId = message.id;
  try {
    await saveGiveaway(i.client, i.guildId, g);
  } catch (error) {
    await message.delete().catch(() => {});
    throw error;
  }
  await creditHost(i.client, g);
  return i.editReply({ content: 'Giveaway started in <#' + channel.id + '>. ID `' + message.id + '`' });
}

export async function manageGiveaway(client, guildId, id, action, count) {
  return Mutex.runExclusive('giveaway:' + id, async () => {
    const list = await getGuildGiveaways(client, guildId);
    const saved = list.find(item => item.messageId === id);
    if (!saved) return 'No TigerBot giveaway found with that message ID on this server.';
    const g = structuredClone(saved);
    const ended = g.ended || g.isEnded;
    const reroll = action === 'reroll';
    if (g.cancelled || g.cancelledByDuplicateSchedule) return 'This giveaway was canceled.';
    if (ended && !reroll) return 'This giveaway has already ended.';
    if (!ended && reroll) return 'End the giveaway before rerolling.';
    if (action === 'timer' && Date.parse(g.endsAt) > Date.now()) return;
    const channel = await client.channels.fetch(g.channelId).catch(error => {
      if (error.code !== 10003) throw error;
      return null;
    });
    if (!channel) {
      if (action === 'delete') {
        await removeGiveaway(client, guildId, id);
        return 'Removed the giveaway for the deleted channel.';
      }
      if (action === 'timer') {
        await saveGiveaway(client, guildId, { ...g, ended: true, isEnded: true, cancelled: true });
      }
      return 'The giveaway channel has been deleted.';
    }
    const message = await channel.messages.fetch(id).catch(error => {
      if (error.code !== 10008) throw error;
      return null;
    });
    if (action === 'delete') {
      if (message) await message.delete();
      await removeGiveaway(client, guildId, id);
      return 'Giveaway deleted without drawing winners.';
    }
    const previous = new Set([...(g.pastWinners || []), ...(g.winnerIds || [])]);
    const pool = (g.participants || []).filter(user => !previous.has(user));
    if (reroll && !pool.length) return 'There are no new eligible entrants to draw.';
    g.pastWinners = [...previous];
    g.winnerIds = selectWinners(pool, count ?? g.winnerCount);
    g.ended = g.isEnded = true;
    g.endedAt ||= action === 'timer' ? g.endsAt : new Date().toISOString();
    if (!g.autoGiveawayId) {
      if (reroll) g.rerolledAt = new Date().toISOString();
      g.regularClaimsTracked = true;
    }
    openAutoClaimWindow(g);
    await saveGiveaway(client, guildId, g);
    const updated = message && await message.edit({
      content: null, embeds: [createGiveawayEmbed(g, 'ended')], components: [createGiveawayButtons(true)],
    }).catch(error => { console.warn('Giveaway panel update failed', error); return false; });
    const sent = await channel.send(createGiveawayWinnerAnnouncement(g)).catch(error => {
      console.error('Giveaway announcement failed', error);
      return false;
    });
    return (reroll ? 'Giveaway rerolled.' : 'Giveaway ended.') +
      (!updated ? ' Original panel unavailable.' : '') + (!sent ? ' Winner announcement failed.' : '');
  });
}

export async function listGiveaways(i) {
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const active = (await getGuildGiveaways(i.client, i.guildId)).filter(g => !g.ended && !g.isEnded && Date.parse(g.endsAt) > Date.now());
  const lines = active.map(g => g.prize.slice(0, 128) + ' · <#' + g.channelId + '> · <t:' +
    Math.floor(Date.parse(g.endsAt) / 1000) + ':R> · `' + g.messageId + '`');
  const content = lines.join('\n') || 'No active giveaways.';
  if (content.length <= 2000) return i.editReply({ content, allowedMentions: { parse: [] } });
  return i.editReply({ files: [{ name: 'active-giveaways.txt', attachment: Buffer.from(content) }] });
}
