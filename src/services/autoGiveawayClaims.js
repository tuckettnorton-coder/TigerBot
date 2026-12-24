// The claim window and successful ticket IDs live in the existing giveaway record.
export const AUTO_CLAIM_DURATION_MS = 24 * 60 * 60 * 1000;

export function openAutoClaimWindow(giveaway, now = Date.now()) {
  if (!giveaway.autoGiveawayId) return;
  // A reroll invalidates old forms/buttons and gives the new winners a full window.
  giveaway.autoClaimOpenedAt = Math.max(now, Number(giveaway.autoClaimOpenedAt || 0) + 1);
}

export function autoClaimRound(giveaway) {
  const round = Number(giveaway?.autoClaimOpenedAt);
  return giveaway?.autoGiveawayId && Number.isSafeInteger(round) && round > 0 ? round : null;
}

export function autoClaimDeadline(giveaway, duration = AUTO_CLAIM_DURATION_MS) {
  const round = autoClaimRound(giveaway);
  return round ? round + duration : 0;
}

export function autoClaimEligibilityError(giveaway, userId, winnerId, round) {
  if (userId !== winnerId) return '❌ Only the winner assigned to this button can claim this giveaway.';
  if (!giveaway?.autoGiveawayId || !(giveaway.ended || giveaway.isEnded) || !autoClaimRound(giveaway)) {
    return '❌ This giveaway claim is no longer available.';
  }
  if (String(autoClaimRound(giveaway)) !== String(round) || !giveaway.winnerIds?.includes(userId)) {
    return '❌ This claim is no longer valid. Please check the latest giveaway winners.';
  }
  if (giveaway.autoClaimTickets?.[userId]) return '✅ You have already claimed this giveaway.';
  return null;
}

export function autoClaimError(giveaway, userId, winnerId, round, now = Date.now()) {
  const error = autoClaimEligibilityError(giveaway, userId, winnerId, round);
  if (error) return error;
  if (now >= autoClaimDeadline(giveaway)) return '❌ Oops! Unfortunately, you did not claim your giveaway within 24 hours.';
  return null;
}
