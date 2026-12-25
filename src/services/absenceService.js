import { createHash } from 'node:crypto';
import { parseRoleDuration, durationLabel, RoleInputError } from './allowedRoleService.js';

export const ABSENCE_ROLE_ID = '1584366241689239632';
export const ABSENCE_LOG_CHANNEL_ID = '1584369898187001956';
export const STAFF_TEAM_ROLE_ID = '1513634231480483991';
const BUILD_TEAM_ROLE_ID = '1584402962455724052';
export const ABSENCE_REVIEWER_ID = '1379011455906484284';
const AUDIT_REASON = '[TigerBot absence]';
const POLL_MS = 5000;
const stamp = ms => '<t:' + Math.floor(ms / 1000) + ':F> (<t:' + Math.floor(ms / 1000) + ':R>)';

export class AbsenceError extends Error {}

export function parseAbsenceDuration(input) {
  let raw = String(input ?? '').trim().toLowerCase();
  if (/^\d+(?:\.\d+)?$/.test(raw)) raw += 'd';
  raw = raw.replace(/\s*(seconds?|secs?)$/, 's')
    .replace(/\s*(minutes?|mins?)$/, 'm').replace(/\s*(hours?|hrs?)$/, 'h')
    .replace(/\s*days?$/, 'd').replace(/\s*(weeks?|wks?)$/, 'w');
  try { return parseRoleDuration(raw); }
  catch (error) {
    if (!(error instanceof RoleInputError)) throw error;
    throw new AbsenceError('Enter a duration from 1 second to 365 days, such as 3 (days), 7d, 2h, or 1 week.');
  }
}

export function isAbsenceStaff(guild, member) {
  return Boolean(member && member.guild?.id === guild.id && (
    member.id === guild.ownerId || member.roles.cache.has(STAFF_TEAM_ROLE_ID) ||
    member.roles.cache.has(BUILD_TEAM_ROLE_ID) ||
    member.roles.cache.has('1584406989474365500') || member.roles.cache.has('1536865838257410119') || member.permissions?.has('ManageGuild')
  ));
}

export function buildAbsenceEmbed(event) {
  if (event.type === 'deny') return {
    title: '🔴 Absence Denied', color: 0xED4245,
    fields: [
      { name: 'Staff Member', value: '<@' + event.userId + '>' },
      { name: 'Reason', value: event.reason },
      { name: 'Duration', value: durationLabel(event.durationMs) },
      { name: 'Reviewed By', value: '<@' + event.reviewedBy + '>' },
    ], timestamp: new Date(event.at).toISOString(), footer: { text: 'TigerBot • Staff Absence' },
  };
  const title = event.approvedBy && ['set', 'update'].includes(event.type) ? '🟢 Absence Accepted · Active' : { set: '🟠 Staff Absence Started', update: '🟠 Staff Absence Updated',
    remove: '🟢 Staff Absence Removed', expire: '🟢 Staff Absence Expired' }[event.type];
  const fields = [
    { name: 'Staff Member', value: '<@' + event.userId + '> (\x60' + event.userId + '\x60)', inline: false },
    { name: 'Absence Role', value: '<@&' + ABSENCE_ROLE_ID + '>', inline: false },
  ];
  if (event.reason) fields.push({ name: 'Reason', value: event.reason, inline: false });
  if (event.approvedBy && ['set', 'update'].includes(event.type)) {
    fields.push({ name: 'Accepted By', value: '<@' + event.approvedBy + '>', inline: true },
      { name: 'Started At', value: stamp(event.requestedAt), inline: false });
  }
  if (event.durationMs) fields.push({ name: 'Duration', value: durationLabel(event.durationMs), inline: true });
  if (event.expiresAt) fields.push({
    name: event.type === 'expire' ? 'Scheduled Expiry' : event.type === 'remove' ? 'Previous Expiry' : 'Expires At',
    value: stamp(event.expiresAt), inline: false,
  });
  if (event.type === 'remove' || event.type === 'expire') fields.push({
    name: 'Ended By', value: event.type === 'remove' ? '<@' + event.userId + '>' : 'Automatically by TigerBot', inline: true,
  });
  if (event.note) fields.push({ name: 'Details', value: event.note, inline: false });
  return { title, color: ['set', 'update'].includes(event.type) && !event.approvedBy ? 0xF1C40F : 0x57F287,
    fields, timestamp: new Date(event.at).toISOString(), footer: { text: 'TigerBot • Staff Absence' } };
}

export class AbsenceService {
  constructor({ logger = console, now = Date.now } = {}) {
    this.logger = logger;
    this.now = now;
    this.locks = new Map();
    this.timer = null;
  }
  targetGuild(guild) {
    return Boolean(guild?.roles?.cache?.has(ABSENCE_ROLE_ID) || guild?.channels?.cache?.has(ABSENCE_LOG_CHANNEL_ID));
  }
  key(guild) { return 'staff_absences_v1_' + guild.id; }
  async read(guild) {
    const db = guild.client.db;
    const state = typeof db.getDurable === 'function' ? await db.getDurable(this.key(guild)) : await db.get(this.key(guild));
    if (state == null) return { active: {}, pending: {}, outbox: [], sent: [], requests: {}, cleanup: [] };
    if (!state.active || !state.pending || !Array.isArray(state.outbox) || !Array.isArray(state.sent)) {
      throw new Error('Absence storage is malformed; refusing to reset it.');
    }
    const copy = structuredClone(state);
    copy.requests ??= {};
    copy.cleanup ??= [];
    if (typeof copy.requests !== 'object' || Array.isArray(copy.requests) || !Array.isArray(copy.cleanup)) {
      throw new Error('Absence request storage is malformed; refusing to reset it.');
    }
    return copy;
  }
  async save(guild, state) {
    if (await guild.client.db.set(this.key(guild), structuredClone(state)) === false) throw new Error('Absence storage write failed.');
  }
  lock(guild, fn) {
    const prior = this.locks.get(guild.id) || Promise.resolve();
    const next = prior.catch(() => {}).then(fn);
    this.locks.set(guild.id, next);
    return next.finally(() => { if (this.locks.get(guild.id) === next) this.locks.delete(guild.id); });
  }
  async member(guild, userId) {
    try { return await guild.members.fetch({ user: userId, force: true }); }
    catch (error) { if (Number(error?.code) === 10007) return null; throw error; }
  }
  async role(guild) {
    try { return await guild.roles.fetch(ABSENCE_ROLE_ID); }
    catch (error) { if (Number(error?.code) === 10011) return null; throw error; }
  }
  assertManageable(guild, role) {
    const bot = guild.members.me;
    if (!role || role.id !== ABSENCE_ROLE_ID || role.managed || !role.editable ||
        !bot?.permissions?.has('ManageRoles')) {
      throw new AbsenceError('TigerBot cannot manage the absence role. Check Manage Roles and the bot role position.');
    }
  }
  assertGrant(guild, member, role) {
    if (!isAbsenceStaff(guild, member)) throw new AbsenceError('Only Tiger Market staff or Build Team members may request an absence.');
    this.assertManageable(guild, role);
    // The self-service marker must not grant new guild-wide permissions.
    if (member.id !== guild.ownerId && !member.permissions?.has(role.permissions.bitfield)) {
      throw new AbsenceError('The absence role grants permissions you do not already have. Ask management to review the role.');
    }
  }
  queue(state, event) {
    if (!state.sent.includes(event.id) && !state.outbox.some(item => item.id === event.id)) state.outbox.push(event);
  }
  async logChannel(guild) {
    const channel = guild.channels.cache.get(ABSENCE_LOG_CHANNEL_ID) ||
      await guild.channels.fetch(ABSENCE_LOG_CHANNEL_ID).catch(() => null);
    return channel?.isTextBased() && typeof channel.send === 'function' && channel.guildId === guild.id ? channel : null;
  }
  async publishRequest(guild, state, request) {
    if (request.messageId) return;
    const channel = await this.logChannel(guild);
    if (!channel) return;
    const message = await channel.send({
      content: '<@' + ABSENCE_REVIEWER_ID + '>',
      embeds: [{
        title: '🟠 Staff Absence Request', color: 0xF1C40F, fields: [
          { name: 'Staff Member', value: '<@' + request.userId + '>', inline: false },
          { name: 'Reason', value: request.reason, inline: false },
          { name: 'Duration', value: durationLabel(request.durationMs), inline: true },
          { name: 'Requested At', value: stamp(request.requestedAt), inline: false },
          { name: 'Status', value: 'Awaiting administrator approval', inline: false },
        ], footer: { text: 'TigerBot • Staff Absence' },
      }],
      components: [{ type: 1, components: [
        { type: 2, style: 3, label: 'Accept Absence', custom_id: 'absence_review:accept:' + request.id },
        { type: 2, style: 4, label: 'Deny', custom_id: 'absence_review:deny:' + request.id },
      ] }],
      allowedMentions: { parse: [], users: [ABSENCE_REVIEWER_ID] },
      nonce: createHash('sha256').update('absence-request:' + request.id).digest('hex').slice(0, 24),
      enforceNonce: true,
    });
    request.messageId = message.id;
    await this.save(guild, state);
  }
  retireRequest(state, request) {
    if (request.messageId && !state.cleanup.includes(request.messageId)) state.cleanup.push(request.messageId);
    delete state.requests[request.userId];
  }
  async cleanRequests(guild, state) {
    if (!state.cleanup.length || state.outbox.length) return;
    const channel = await this.logChannel(guild);
    if (!channel?.messages) return;
    for (const id of [...state.cleanup]) {
      try {
        await channel.messages.delete(id);
      } catch (error) {
        if (Number(error?.code) !== 10008) {
          this.logger.error('Absence request deletion will retry:', error);
          continue;
        }
      }
      state.cleanup = state.cleanup.filter(item => item !== id);
      await this.save(guild, state);
    }
  }
  async request(guild, userId, id, durationMs, reason) {
    if (!this.targetGuild(guild)) throw new AbsenceError('This command is only available in Tiger Market.');
    if (!Number.isSafeInteger(durationMs) || durationMs < 1000 || durationMs > 365 * 86400000) throw new AbsenceError('Invalid absence duration.');
    reason = String(reason ?? '').trim();
    if (!reason || reason.length > 1024) throw new AbsenceError('Enter a reason between 1 and 1024 characters.');
    return this.lock(guild, async () => {
      const state = await this.read(guild);
      const member = await this.member(guild, userId);
      this.assertGrant(guild, member, await this.role(guild));
      if (state.requests[userId] || state.pending[userId]) throw new AbsenceError('You already have a pending absence request or change.');
      const request = { id, userId, durationMs, reason, requestedAt: this.now() };
      state.requests[userId] = request;
      await this.save(guild, state);
      try { await this.publishRequest(guild, state, request); }
      catch (error) { this.logger.error('Absence request delivery will retry:', error); }
      return { queued: !request.messageId };
    });
  }
  async review(guild, actorId, requestId, messageId, decision) {
    if (!this.targetGuild(guild) || !['accept', 'deny'].includes(decision)) throw new AbsenceError('Invalid absence review.');
    return this.lock(guild, async () => {
      const state = await this.read(guild);
      const actor = await this.member(guild, actorId);
      if (!actor || (actor.id !== guild.ownerId && !actor.permissions?.has('Administrator'))) {
        throw new AbsenceError('Only administrators can review absence requests.');
      }
      const request = Object.values(state.requests).find(item => item.id === requestId && item.messageId === messageId);
      if (!request) throw new AbsenceError('This absence request is no longer pending.');
      if (request.approvedBy || state.pending[request.userId]) throw new AbsenceError('This request is already being processed.');
      if (decision === 'deny') {
        this.retireRequest(state, request);
        this.queue(state, { ...request, id: 'deny:' + request.id, type: 'deny', at: this.now(), reviewedBy: actorId });
        await this.save(guild, state);
        await this.flush(guild, state);
        await this.cleanRequests(guild, state);
        return { denied: true };
      }
      const member = await this.member(guild, request.userId);
      this.assertGrant(guild, member, await this.role(guild));
      const now = this.now();
      const op = { id: 'accept:' + request.id, userId: request.userId,
        type: member.roles.cache.has(ABSENCE_ROLE_ID) || state.active[request.userId] ? 'update' : 'set',
        requestedAt: now, expiresAt: now + request.durationMs, durationMs: request.durationMs,
        reason: request.reason, approvedBy: actorId, requestId: request.id };
      request.approvedBy = actorId;
      state.pending[request.userId] = op;
      await this.save(guild, state);
      let event;
      try { event = await this.finish(guild, state, op); }
      catch (error) { this.logger.error('Approved absence change pending; will retry:', error); return { pending: true }; }
      if (!event) throw new AbsenceError('The staff member or absence role is no longer eligible.');
      await this.flush(guild, state);
      await this.cleanRequests(guild, state);
      return { event };
    });
  }
  async flush(guild, state) {
    if (!state.outbox.length) return;
    const channel = guild.channels.cache.get(ABSENCE_LOG_CHANNEL_ID) ||
      await guild.channels.fetch(ABSENCE_LOG_CHANNEL_ID).catch(() => null);
    if (!channel?.isTextBased() || typeof channel.send !== 'function' || channel.guildId !== guild.id) return;
    while (state.outbox.length) {
      const event = state.outbox[0];
      try {
        await channel.send({ embeds: [buildAbsenceEmbed(event)], allowedMentions: { parse: [] },
          nonce: createHash('sha256').update(event.id).digest('hex').slice(0, 24), enforceNonce: true });
        state.outbox.shift();
        state.sent.push(event.id);
        state.sent = state.sent.slice(-4000);
        await this.save(guild, state);
      } catch (error) { this.logger.error('Absence log delivery failed; retrying:', error); break; }
    }
  }
  // Persist intent first, then idempotently apply the role mutation and
  // atomically save the completed absence plus its pending log.
  async finish(guild, state, op) {
    const member = await this.member(guild, op.userId);
    const held = Boolean(member?.roles.cache.has(ABSENCE_ROLE_ID));
    const role = await this.role(guild);
    const now = this.now();
    const isSet = op.type === 'set' || op.type === 'update';
    if (isSet && op.expiresAt > now) {
      if (!member || !role || (!held && !isAbsenceStaff(guild, member))) {
        delete state.pending[op.userId];
        if (op.requestId && state.requests[op.userId]?.id === op.requestId) this.retireRequest(state, state.requests[op.userId]);
        await this.save(guild, state);
        return null;
      }
      if (!held) {
        this.assertGrant(guild, member, role);
        await member.roles.add(ABSENCE_ROLE_ID, AUDIT_REASON + ' Started by ' + (op.approvedBy || op.userId));
      }
      state.active[op.userId] = { ...op };
    } else {
      if (isSet) op = { ...op, id: 'expire:' + op.id, type: 'expire' };
      if (held && role) {
        this.assertManageable(guild, role);
        await member.roles.remove(ABSENCE_ROLE_ID, AUDIT_REASON + (op.type === 'expire' ? ' Expired' : ' Ended by ' + op.userId));
      }
      if (!held || !role) op = { ...op, note: 'The absence role was already absent; the saved absence was cleared.' };
      delete state.active[op.userId];
    }
    delete state.pending[op.userId];
    if (op.requestId && state.requests[op.userId]?.id === op.requestId) this.retireRequest(state, state.requests[op.userId]);
    const event = { ...op, at: now };
    this.queue(state, event);
    await this.save(guild, state);
    if (op.type === 'set') await guild.client.teamStats?.record(guild, op.userId, 'absence', op.id, null, member);
    return event;
  }
  async change(guild, userId, action, id, durationMs) {
    if (!this.targetGuild(guild) || !['set', 'remove'].includes(action)) throw new AbsenceError('This command is only available in Tiger Market.');
    if (action === 'set' && (!Number.isSafeInteger(durationMs) || durationMs < 1000 || durationMs > 365 * 86400000)) {
      throw new AbsenceError('Invalid absence duration.');
    }
    return this.lock(guild, async () => {
      const state = await this.read(guild);
      if (state.sent.includes(id) || state.outbox.some(event => event.id === id)) return { duplicate: true };
      const member = await this.member(guild, userId);
      if (!member) throw new AbsenceError('You are no longer a member of this server.');
      const held = member.roles.cache.has(ABSENCE_ROLE_ID);
      const previous = state.active[userId];
      const pending = state.pending[userId];
      if (pending?.id === id) return { pending: true };
      const role = await this.role(guild);
      if (action === 'remove' && state.requests[userId] && !held && !previous && !pending) {
        this.retireRequest(state, state.requests[userId]);
        await this.save(guild, state);
        await this.cleanRequests(guild, state);
        return { cancelled: true };
      }
      if (action === 'set') {
        this.assertGrant(guild, member, role);
      } else {
        if (!isAbsenceStaff(guild, member) && !held && !previous && !pending) {
          throw new AbsenceError('Only Tiger Market staff or Build Team members may use this command.');
        }
        if (!held && !previous && !pending) throw new AbsenceError('You are not currently on absence.');
        if (held && role) this.assertManageable(guild, role);
      }
      const now = this.now();
      const original = pending?.type === 'set' || pending?.type === 'update' ? pending : previous;
      const op = { id, userId, type: action === 'set' && (held || previous) ? 'update' : action,
        requestedAt: now, expiresAt: action === 'set' ? now + durationMs : original?.expiresAt ?? null,
        durationMs: action === 'set' ? durationMs : original?.durationMs ?? null };
      if (action === 'remove' && state.requests[userId]) this.retireRequest(state, state.requests[userId]);
      state.pending[userId] = op;
      await this.save(guild, state);
      let event;
      try { event = await this.finish(guild, state, op); }
      catch (error) { this.logger.error('Absence change pending; will retry:', error); return { pending: true }; }
      if (!event) throw new AbsenceError('The absence could not be applied because your staff access or the role changed.');
      await this.flush(guild, state);
      await this.cleanRequests(guild, state);
      return { event, logQueued: state.outbox.some(item => item.id === event.id) };
    });
  }
  async reconcile(guild) {
    if (!this.targetGuild(guild)) return;
    return this.lock(guild, async () => {
      const state = await this.read(guild);
      for (const op of Object.values(state.pending)) {
        try { await this.finish(guild, state, op); }
        catch (error) { this.logger.error('Pending absence action will retry:', error); }
      }
      for (const [userId, active] of Object.entries(state.active)) {
        if (state.pending[userId] || active.expiresAt > this.now()) continue;
        try {
          const op = { ...active, id: 'expire:' + active.id, type: 'expire' };
          state.pending[userId] = op;
          await this.save(guild, state);
          await this.finish(guild, state, op);
        } catch (error) { this.logger.error('Absence expiry will retry:', error); }
      }
      for (const request of Object.values(state.requests)) {
        if (request.approvedBy) continue;
        try { await this.publishRequest(guild, state, request); }
        catch (error) { this.logger.error('Absence request delivery will retry:', error); }
      }
      await this.flush(guild, state);
      await this.cleanRequests(guild, state);
    });
  }
  start(client) {
    if (this.timer) return;
    const tick = async () => {
      try {
        for (const guild of client.guilds.cache.values()) {
          if (guild.available && this.targetGuild(guild)) {
            await this.reconcile(guild).catch(error => this.logger.error('Absence reconciliation failed:', error));
          }
        }
      } finally {
        this.timer = setTimeout(tick, POLL_MS);
        this.timer.unref?.();
      }
    };
    this.timer = setTimeout(tick, 0);
    this.timer.unref?.();
  }
}
export const absenceService = new AbsenceService();

