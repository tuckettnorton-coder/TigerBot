import { randomUUID } from 'node:crypto';

const drafts = new Map();
const key = (guildId, userId) => `${guildId}:${userId}`;
const DRAFT_TTL = 15 * 60 * 1000;

export function startBuildingDraft(guildId, userId) {
  const draft = { sessionId: randomUUID().replaceAll('-', ''), updatedAt: Date.now() };
  drafts.set(key(guildId, userId), draft);
  return draft;
}
export function getBuildingDraft(guildId, userId, sessionId) {
  const id = key(guildId, userId);
  const draft = drafts.get(id);
  if (!draft || !sessionId || draft.sessionId !== sessionId) return null;
  if (!draft.completing && Date.now() - draft.updatedAt > DRAFT_TTL) {
    drafts.delete(id);
    return null;
  }
  return draft;
}
export function setBuildingDraft(guildId, userId, sessionId, data) {
  const draft = getBuildingDraft(guildId, userId, sessionId);
  if (!draft || draft.completing) return null;
  Object.assign(draft, data, { updatedAt: Date.now() });
  return draft;
}
export function clearBuildingDraft(guildId, userId, sessionId) {
  if (!getBuildingDraft(guildId, userId, sessionId)) return false;
  return drafts.delete(key(guildId, userId));
}
export const BUILDING_SESSION_EXPIRED = '❌ This building ticket session expired or was replaced. Please start a new building ticket.';
