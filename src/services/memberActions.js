import { getWarningsKey } from '../utils/database/keys.js';
import { getWarningResetCutoff, isActiveWarning } from './moderation/warningReset.js';

const time = value => new Date(value).getTime() || 0;
const stamp = value => value ? '<t:' + Math.floor(value / 1000) + ':f>' : 'Date unavailable';
const person = id => id ? '<@' + id + '>' : 'Unknown';
const clean = value => String(value || 'Not recorded').replace(/([\\*_~`|<>])/g, '\\$1').replace(/@/g, '@\u200b');

// Read individual case keys too: the shared recent-case list rolls over at 1,000.
async function scan(db, prefix, visit) {
  const keys = (await db.list(prefix)).filter(key => key.startsWith(prefix));
  for (let i = 0; i < keys.length; i += 16) {
    const rows = await Promise.all(keys.slice(i, i + 16).map(key => db.get(key)));
    for (const row of rows) if (row) visit(row);
  }
}

export async function memberActions(db, guildId, userId) {
  const rows = [];
  const [warnings, cutoff, recent] = await Promise.all([
    db.get(getWarningsKey(guildId, userId)), getWarningResetCutoff(db, guildId),
    db.get('moderation_cases_list_' + guildId),
  ]);
  const cases = new Map();
  function addCase(item) {
    if (!item) return;
    if ((item.targetUserId ?? item.metadata?.userId) !== userId) return;
    const key = [item.auditId, item.caseId, item.action, item.createdAt].join(':');
    cases.set(key, item);
  }
  for (const item of recent || []) addCase(item);
  await scan(db, 'moderation_case_' + guildId + '_', addCase);
  await scan(db, 'member_audit_' + guildId + '_' + userId + '_', addCase);

  const warningCases = new Map();
  for (const item of cases.values()) {
    if (item.metadata?.warningId != null) warningCases.set(String(item.metadata.warningId), item);
  }
  const matched = new Set();
  for (const w of warnings || []) {
    if (!w || (w.userId && w.userId !== userId)) continue;
    const item = warningCases.get(String(w.id)) || [...cases.values()].find(c =>
      !matched.has(c) && c.action === 'User Warned' && !c.metadata?.warningId &&
      c.metadata?.timestamp === w.timestamp && w.timestamp != null &&
      c.moderatorId === w.moderatorId && c.reason === w.reason);
    if (item) matched.add(item);
    const state = isActiveWarning(w, cutoff) ? 'Active' : w.status === 'deleted' ? 'Removed' : 'Before reset';
    rows.push({ at: time(w.timestamp || w.id), title: 'Warning · ' + state,
      detail: 'Moderator ' + person(w.moderatorId) + (item ? ' · Case #' + item.caseId : ''),
      reason: w.reason });
  }
  for (const item of cases.values()) {
    if (matched.has(item)) continue;
    const label = item.action === 'Member Untimeouted' ? 'Timeout removed' : item.action;
    let detail = 'Moderator ' + person(item.moderatorId ?? item.metadata?.moderatorId);
    if (item.caseId != null) detail += ' · Case #' + item.caseId;
    if (item.duration) detail += ' · ' + item.duration;
    if (item.endsAt) detail += ' · Until ' + stamp(time(item.endsAt));
    rows.push({ at: time(item.createdAt), title: label || 'Moderation action', detail, reason: item.reason });
  }

  await scan(db, 'ticket_lifecycle_meta_' + guildId + '_', ticket => {
    if (ticket.ownerId !== userId) return;
    const code = ticket.code ? '#' + ticket.code : 'ID ' + ticket.ticketId;
    const service = ticket.service || ticket.section || 'Ticket';
    rows.push({ ticket: { id: ticket.ticketId, code, service, status: ticket.status, closedAt: time(ticket.changes?.find(c => c.type === 'close')?.at) },
      at: time(ticket.createdAt), title: 'Ticket opened · ' + code,
      detail: clean(service) + ' · ' + (ticket.status || 'Unknown status'), reason: ticket.openingReason });
    for (const change of ticket.changes || []) {
      const renamed = change.type === 'rename';
      let detail = 'By ' + person(change.actorId);
      if (renamed) detail += ' · ' + clean(change.oldName) + ' → ' + clean(change.newName);
      rows.push({ ticketChange: true, at: time(change.at), title: (renamed ? 'Ticket renamed · ' : 'Ticket closed · ') + code,
        detail, reason: change.reason });
    }
  });
  return rows.sort((a, b) => b.at - a.at);
}

// Split lengthy answers without discarding the end or exceeding embed limits.
export function actionPages(rows) {
  const pages = [[]];
  for (const row of rows) {
    const parts = clean(row.reason).match(/[\s\S]{1,400}/gu);
    for (const [i, part] of parts.entries()) {
      const name = row.title + (i ? ' · Continued' : '');
      const value = stamp(row.at) + ' · ' + row.detail + '\n' + (i ? '' : '**Reason**  ') + part;
      let page = pages.at(-1);
      if (page.length >= 5 || page.reduce((n, f) => n + f.name.length + f.value.length, 0) + name.length + value.length > 5500) {
        page = [];
        pages.push(page);
      }
      page.push({ name: name.slice(0, 256), value: value.slice(0, 1024) });
    }
  }
  return pages;
}
