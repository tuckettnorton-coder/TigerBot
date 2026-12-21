import { createHash } from 'node:crypto';
import { parseRoleDuration, durationLabel, RoleInputError } from './allowedRoleService.js';

export const ABSENCE_ROLE_ID = '1584366241689239632';
export const ABSENCE_LOG_CHANNEL_ID = '1584369898187001956';
export const STAFF_TEAM_ROLE_ID = '1513634231480483991';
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
    member.id === guild.ownerId || member.roles.cache.has(STAFF_TEAM_ROLE_ID) || member.permissions?.has('ManageGuild')
  ));
}

export function buildAbsenceEmbed(event) {
  const title = { set: '🟠 Staff Absence Started', update: '🟠 Staff Absence Updated',
    remove: '🟢 Staff Absence Removed', expire: '🟢 Staff Absence Expired' }[event.type];
  const fields = [
    { name: 'Staff Member', value: '<@' + event.userId + '> (\x60' + event.userId + '\x60)', inline: false },
    { name: 'Absence Role', value: '<@&' + ABSENCE_ROLE_ID + '>', inline: false },
  ];
  if (event.durationMs) fields.push({ name: 'Duration', value: durationLabel(event.durationMs), inline: true });
  if (event.expiresAt) fields.push({
    name: event.type === 'expire' ? 'Scheduled Expiry' : event.type === 'remove' ? 'Previous Expiry' : 'Expires At',
    value: stamp(event.expiresAt), inline: false,
  });
  if (event.type === 'remove' || event.type === 'expire') fields.push({
    name: 'Ended By', value: event.type === 'remove' ? '<@' + event.userId + '>' : 'Automatically by TigerBot', inline: true,
  });
  if (event.note) fields.push({ name: 'Details', value: event.note, inline: false });
  return { title, color: ['set', 'update'].includes(event.type) ? 0xF1C40F : 0x57F287,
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
    if (state == null) return { active: {}, pending: {}, outbox: [], sent: [] };
    if (!state.active || !state.pending || !Array.isArray(state.outbox) || !Array.isArray(state.sent)) {
      throw new Error('Absence storage is malformed; refusing to reset it.');
    }
    return structuredClone(state);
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
    if (!isAbsenceStaff(guild, member)) throw new AbsenceError('Only Tiger Market staff may set an absence.');
    this.assertManageable(guild, role);
    // The self-service marker must not grant new guild-wide permissions.
    if (member.id !== guild.ownerId && !member.permissions?.has(role.permissions.bitfield)) {
      throw new AbsenceError('The absence role grants permissions you do not already have. Ask management to review the role.');
    }
  }
  queue(state, event) {
    if (!state.sent.includes(event.id) && !state.outbox.some(item => item.id === event.id)) state.outbox.push(event);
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
        await this.save(guild, state);
        return null;
      }
      if (!held) {
        this.assertGrant(guild, member, role);
        await member.roles.add(ABSENCE_ROLE_ID, AUDIT_REASON + ' Started by ' + op.userId);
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
    const event = { ...op, at: now };
    this.queue(state, event);
    await this.save(guild, state);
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
      if (action === 'set') {
        this.assertGrant(guild, member, role);
      } else {
        if (!isAbsenceStaff(guild, member) && !held && !previous && !pending) {
          throw new AbsenceError('Only Tiger Market staff may use this command.');
        }
        if (!held && !previous && !pending) throw new AbsenceError('You are not currently on absence.');
        if (held && role) this.assertManageable(guild, role);
      }
      const now = this.now();
      const original = pending?.type === 'set' || pending?.type === 'update' ? pending : previous;
      const op = { id, userId, type: action === 'set' && (held || previous) ? 'update' : action,
        requestedAt: now, expiresAt: action === 'set' ? now + durationMs : original?.expiresAt ?? null,
        durationMs: action === 'set' ? durationMs : original?.durationMs ?? null };
      state.pending[userId] = op;
      await this.save(guild, state);
      let event;
      try { event = await this.finish(guild, state, op); }
      catch (error) { this.logger.error('Absence change pending; will retry:', error); return { pending: true }; }
      if (!event) throw new AbsenceError('The absence could not be applied because your staff access or the role changed.');
      await this.flush(guild, state);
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
      await this.flush(guild, state);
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
