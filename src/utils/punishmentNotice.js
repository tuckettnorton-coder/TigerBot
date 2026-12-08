// Private, member-facing punishment embeds. Never let a failed DM block moderation.
const ACTIONS = {
  warn: { title: 'Warning', text: 'You have received a warning.', color: 0xf1c40f },
  timeout: { title: 'Timeout', text: 'You have been timed out.', color: 0xe67e22 },
  kick: { title: 'Kick', text: 'You have been kicked from the server.', color: 0xe74c3c },
  ban: { title: 'Ban', text: 'You have been banned from the server.', color: 0xe74c3c },
};

export function buildPunishmentNotice({ guild, action, reason, durationMs, endsAt, totalCount, state = 'complete' }) {
  const style = ACTIONS[action];
  const headline = state === 'pending'
    ? 'A moderator is processing this action.'
    : state === 'failed'
      ? 'This moderation action could not be completed.'
      : style.text;
  const lines = [headline, '', `**Server:** ${guild.name}`];
  if (action === 'timeout') {
    const minutes = Math.floor(durationMs / 60000);
    const duration = minutes % 1440 === 0 ? `${minutes / 1440} day(s)`
      : minutes % 60 === 0 ? `${minutes / 60} hour(s)` : `${minutes} minute(s)`;
    lines.push(`**Duration:** ${duration}`);
    if (endsAt) lines.push(`**Ends:** <t:${Math.floor(endsAt / 1000)}:F> (<t:${Math.floor(endsAt / 1000)}:R>)`);
  }
  if (action === 'ban') lines.push('**Duration:** Permanent (unless unbanned)');
  if (action === 'warn' && totalCount != null) lines.push(`**Total warnings:** ${totalCount}`);
  // Keep the reason intact within Discord's per-embed description limit.
  const prefix = lines.join('\n') + '\n\n**Reason:** ';
  const value = String(reason || 'No reason provided');
  const available = 4096 - prefix.length;
  const description = prefix + (value.length > available ? value.slice(0, available - 1) + '…' : value);
  const title = state === 'pending' ? `${style.title} Notice — Pending`
    : state === 'failed' ? `${style.title} Notice — Not Completed` : `${style.title} Notice`;
  return { embeds: [{ title, description, color: style.color, timestamp: new Date().toISOString() }],
    allowedMentions: { parse: [] } };
}

export async function sendPunishmentNotice(user, details) {
  try {
    return await user.send(buildPunishmentNotice(details));
  } catch {
    return null;
  }
}

// A kick/ban can remove the last shared server and prevent later DMs.
// Send a pending notice after permission checks, then update it to the real outcome.
export async function withRemovalNotice(user, details, performAction) {
  const notice = await sendPunishmentNotice(user, { ...details, state: 'pending' });
  let result;
  try {
    result = await performAction();
  } catch (error) {
    if (notice) {
      try { await notice.edit(buildPunishmentNotice({ ...details, state: 'failed' })); } catch {}
    }
    throw error;
  }
  if (notice) {
    try {
      await notice.edit(buildPunishmentNotice(details));
      return { result, dmStatus: 'Delivered' };
    } catch {
      return { result, dmStatus: 'Initial notice delivered; final update failed' };
    }
  }
  return { result, dmStatus: 'Could not deliver' };
}
