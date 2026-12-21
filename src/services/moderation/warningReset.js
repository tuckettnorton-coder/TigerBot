// A reset is a persistent visibility boundary for active warnings. Keep old
// records for audit/history and avoid deleting warnings created after the reset.
export const getWarningResetKey = guildId => `guild:${guildId}:moderation:warning-reset:v1`;
const inFlight = new Map();

export async function getWarningResetCutoff(store, guildId) {
  const marker = await store.get(getWarningResetKey(guildId), null);
  return Number.isSafeInteger(marker?.cutoff) && marker.cutoff > 0 ? marker.cutoff : null;
}

export async function resetGuildWarningsOnce(store, guildId, now = Date.now) {
  if (!guildId) throw new Error('A guild ID is required to reset warnings.');
  if (inFlight.has(guildId)) return inFlight.get(guildId);
  const operation = (async () => {
    const existing = await getWarningResetCutoff(store, guildId);
    if (existing !== null) return { cutoff: existing, reset: false };
    const cutoff = now();
    if (!Number.isSafeInteger(cutoff) || cutoff <= 0) throw new Error('Invalid warning reset time.');
    const saved = await store.set(getWarningResetKey(guildId), { cutoff });
    if (saved === false) throw new Error('Could not persist the warning reset.');
    return { cutoff, reset: true };
  })();
  inFlight.set(guildId, operation);
  try { return await operation; }
  finally { if (inFlight.get(guildId) === operation) inFlight.delete(guildId); }
}

export function isActiveWarning(warning, cutoff = null) {
  if (!warning || warning.status === 'deleted') return false;
  if (cutoff === null) return true;
  const time = Number(warning.timestamp ?? warning.id);
  return Number.isFinite(time) && time >= cutoff;
}
