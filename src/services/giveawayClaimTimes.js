import { EmbedBuilder, escapeMarkdown } from 'discord.js';
import { DAILY_CHANNEL_ID, BIG_CHANNEL_ID, QUICK_CHANNEL_ID, loadGiveawayRules } from '../commands/Giveaway/giveawayrulesupdate.js';
import { getUpdateStateKey } from '../utils/updateState.js';
import { durationMs } from './giveawayActions.js';
import { autoClaimDeadline, autoClaimEligibilityError, autoClaimRound } from './autoGiveawayClaims.js';

const channels = new Map([
  [DAILY_CHANNEL_ID, 'dailyTime'],
  [BIG_CHANNEL_ID, 'bigTime'],
  [QUICK_CHANNEL_ID, 'quickTime'],
]);

export function claimDuration(value) {
  const text = String(value).trim();
  const ms = /[a-z]/i.test(text) && durationMs(text);
  if (!ms) throw new Error('Use a positive claim time with units, such as 30 minutes, 6h or 1 day.');
  return ms;
}

export async function claimWindows(client, guildId) {
  // Read once per submission, including when a modal was opened before an update.
  const state = await client.db.get(getUpdateStateKey(guildId), {});
  const rules = { ...loadGiveawayRules(), ...state?.giveawayRules };
  return channelId => {
    const key = channels.get(String(channelId));
    const label = key ? rules[key] : '24 hours';
    return { label, ms: claimDuration(label) };
  };
}

export function latePanel(guildId, g, userId, start, window, submittedAt) {
  const stamp = ms => '<t:' + Math.floor(ms / 1000) + ':f>';
  const link = 'https://discord.com/channels/' + guildId + '/' + g.channelId + '/' + g.messageId;
  return new EmbedBuilder().setColor(0xed4245).setTitle('❌ Giveaway Claim Denied')
    .setDescription('<@' + userId + '> missed the **' + window.label + '** claim window for [this giveaway](' + link + ').')
    .addFields(
      { name: 'Prize', value: escapeMarkdown(String(g.prize || 'Unknown').slice(0, 256)), inline: true },
      { name: 'Channel', value: '<#' + g.channelId + '>', inline: true },
      { name: 'Deadline', value: stamp(start + window.ms) + ' (<t:' + Math.floor((start + window.ms) / 1000) + ':R>)' },
      { name: 'Claim attempted', value: stamp(submittedAt) },
    ).setFooter({ text: 'Discord ID • ' + userId });
}

export async function autoClaimDenial(client, interaction, g, winnerId, round) {
  const now = interaction.createdTimestamp ?? Date.now();
  const userId = interaction.user.id;
  // Check ownership, duplicates and stale buttons before revealing draw details.
  const error = autoClaimEligibilityError(g, userId, winnerId, round);
  if (error) return { content: error };
  try {
    const window = (await claimWindows(client, interaction.guildId))(g.channelId);
    const start = autoClaimRound(g);
    if (now < autoClaimDeadline(g, window.ms)) return null;
    return { embeds: [latePanel(interaction.guildId, g, userId, start, window, now)], allowedMentions: { parse: [] } };
  } catch (error) {
    console.error('Could not verify giveaway claim time', error);
    return { content: 'Could not verify the claim deadline. Please try again or contact staff.' };
  }
}
