import { EmbedBuilder, escapeMarkdown } from 'discord.js';
import { getGuildGiveaways, saveGiveaway } from '../utils/giveaways.js';
import { claimWindows, latePanel } from './giveawayClaimTimes.js';
import { Mutex } from '../utils/mutex.js';

function drawTime(g) {
  return Date.parse(g.rerolledAt || g.endedAt || g.endsAt);
}

function wins(records, guildId, userId) {
  return records.filter(g => (!g.guildId || g.guildId === guildId) && g.messageId &&
    !g.autoGiveawayId && !g.cancelled && !g.cancelledByDuplicateSchedule &&
    (g.ended || g.isEnded) && Array.isArray(g.winnerIds) && g.winnerIds.includes(userId) &&
    Number.isFinite(drawTime(g)))
    .sort((a, b) => drawTime(b) - drawTime(a) || String(b.messageId).localeCompare(String(a.messageId)));
}

// Called inside the ticket creation lock for this guild, member and ticket type.
// Re-read under the draw lock so rerolls and other winners cannot overwrite claims.
async function reserve(guild, userId, ticketId, submittedAt) {
  const windowFor = await claimWindows(guild.client, guild.id);
  const eligible = g => submittedAt >= drawTime(g) && submittedAt < drawTime(g) + windowFor(g.channelId).ms;
  const load = async () => wins(await getGuildGiveaways(guild.client, guild.id), guild.id, userId);
  const claim = g => g.regularClaims?.[userId];
  const select = list => list.find(g => claim(g)?.ticketId === ticketId) || list.find(g => !claim(g) && eligible(g));
  for (let attempt = 0; attempt < 3; attempt++) {
    const list = await load();
    const candidate = select(list);
    if (!candidate) {
      const expired = list.find(g => !claim(g) && drawTime(g) <= submittedAt);
      if (expired) return { expired, window: windowFor(expired.channelId) };
      return { previous: list.find(g => claim(g)) };
    }
    const result = await Mutex.runExclusive('giveaway:' + candidate.messageId, async () => {
      const g = select(await load());
      if (!g || g.messageId !== candidate.messageId) return null;
      if (!claim(g)) {
        const record = { ticketId, claimedAt: new Date(submittedAt).toISOString(), wonAt: drawTime(g) };
        await saveGiveaway(guild.client, guild.id, {
          ...g, regularClaims: { ...g.regularClaims, [userId]: record },
        });
      }
      return { win: g };
    });
    if (result) return result;
  }
  throw new Error('Giveaway results changed during verification');
}

export async function regularClaimPanel(guild, userId, ticketId, ign, submittedAt = Date.now()) {
  const panel = new EmbedBuilder();
  let result;
  try {
    result = await reserve(guild, userId, ticketId, submittedAt);
  } catch (error) {
    console.error('Giveaway verification failed for ticket ' + ticketId, error);
    return panel.setColor(0xf0ad32).setTitle('⚠️ Giveaway Verification Pending')
      .setDescription('Could not verify the claim for <@' + userId + '>. Staff must check the record before paying.');
  }
  const { win, previous, expired, window } = result;
  if (expired) return latePanel(guild.id, expired, userId, drawTime(expired), window, submittedAt);
  if (!win) {
    return panel.setColor(0xed4245).setTitle('❌ Giveaway Claim Denied')
      .setDescription(previous
        ? '<@' + userId + '> has no unclaimed wins. The latest win was already claimed in <#' +
          previous.regularClaims[userId].ticketId + '>.'
        : 'No matching regular giveaway win was found for <@' + userId + '>.')
      .setFooter({ text: 'Discord ID • ' + userId });
  }
  const time = Math.floor(drawTime(win) / 1000);
  const name = String(ign || '').replace(/[`\r\n]/g, '').trim().slice(0, 64) || 'Unknown';
  const source = 'https://discord.com/channels/' + guild.id + '/' + win.channelId + '/' + win.messageId;
  return panel.setColor(0x23a55a).setTitle('✅ Giveaway Win Confirmed!')
    .setDescription('**<@' + userId + '>** won [this giveaway](' + source + ').' +
      (win.regularClaimsTracked ? '' : '\n⚠️ This draw predates tracking. Check earlier tickets before paying.'))
    .addFields(
      { name: 'Prize', value: escapeMarkdown(String(win.prize || 'Unknown').slice(0, 256)), inline: true },
      { name: 'Host', value: win.hostId ? '<@' + win.hostId + '>' : 'Unknown', inline: true },
      { name: 'IGN (submitted)', value: '`' + name + '`', inline: true },
      { name: 'Won', value: '<t:' + time + ':f> (<t:' + time + ':R>)' },
    )
    .setFooter({ text: 'Verified from the giveaway • Discord ID ' + userId });
}
