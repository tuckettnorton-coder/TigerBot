import { rewards as levelRewards } from './tigerLevels.js';
import { STAFF_ACTIVITY_ROLES, tracksStaff } from '../config/staffActivity.js';
import { isGuildAdmin } from '../utils/guildAccess.js';
import { createHash, randomUUID } from 'node:crypto';

export const ALLOWED_ROLE_IDS = Object.freeze([
  '1572739717349380106', '1572736966326231101', '1529641819040645341',
  '1580003875375550595', '1513948994898759911', '1571057203388092566',
  '1571059236790599740', '1508954719006232806', '1585461267785846784',
  ...levelRewards.map(([, id]) => id),
]);
export const ROLE_LOG_CHANNEL_ID = '1584363054680907907';
export const ROLE_LOG_STAFF_ID = '1513634231480483991';
export const ROLE_AUDIT_PREFIX = '[TigerBot allowed-role]';
export const ROLE_ACTIONS = Object.freeze(['give', 'remove', 'tempgive', 'tempremove']);
const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
const MAX_DURATION = 365 * UNIT_MS.d;
const pairKey = (userId, roleId) => `${userId}:${roleId}`;
const roleAllowed = roleId => ALLOWED_ROLE_IDS.includes(roleId);
const isStaffActor = (guild, member) => Boolean(member && member.id !== guild.client.user.id &&
  !member.user?.bot && tracksStaff(member));

// Discord authorizes the slash command itself. Only current Tiger Market staff
// can use that authorization to delegate the approved-role operations to the bot.
export function canUseDelegatedRoleCommand(guild, actor) {
  return Boolean(actor?.guild?.id === guild.id && isStaffActor(guild, actor) && actor.roles.cache.has(ROLE_LOG_STAFF_ID));
}

export class RoleInputError extends Error {}

export function parseRoleDuration(raw) {
  const text = String(raw ?? '').trim().toLowerCase();
  const match = /^(\d+(?:\.\d+)?)\s*([smhdw])$/.exec(text);
  const duration = match ? Number(match[1]) * UNIT_MS[match[2]] : NaN;
  if (!Number.isSafeInteger(duration) || duration < 1000 || duration > MAX_DURATION) {
    throw new RoleInputError('Enter a duration from 1s to 365d, e.g. 30m, 2h, 7d or 1w.');
  }
  return duration;
}

export function durationLabel(ms) {
  let seconds = Math.max(0, Math.ceil(ms / 1000));
  const parts = [];
  for (const [label, unit] of [['d', 86400], ['h', 3600], ['m', 60], ['s', 1]]) {
    const count = Math.floor(seconds / unit);
    if (count) parts.push(`${count}${label}`);
    seconds %= unit;
  }
  return parts.join(' ') || '0s';
}

export function assertRoleAccess(guild, actor, target, role, delegated = false) {
  if (!role || !roleAllowed(role.id) || (role.guild?.id && role.guild.id !== guild.id)) {
    throw new RoleInputError('Only the configured roles can be changed.');
  }
  if (!actor || !target || actor.guild?.id !== guild.id || target.guild?.id !== guild.id) {
    throw new RoleInputError('Both users must be members of this server.');
  }
  const owner = actor.id === guild.ownerId;
  const privileged = isGuildAdmin(guild, actor.id, actor);
  const staffDelegated = delegated === true && canUseDelegatedRoleCommand(guild, actor);
  if (!privileged && !staffDelegated && !actor.permissions?.has('ManageRoles')) {
    throw new RoleInputError('You need staff access to this command or Manage Roles permission.');
  }
  const bot = guild.members.me;
  if (!bot?.permissions?.has('ManageRoles') || role.managed || role.editable !== true ||
      bot.roles.highest.comparePositionTo(role) <= 0) {
    const error = new RoleInputError('TigerBot cannot manage this role. Check its Manage Roles permission and role position.');
    error.retryable = true;
    throw error;
  }
  // Never let a delegated non-owner modify the server owner. The bot's
  // own permissions and editable role hierarchy always apply.
  if (!owner && target.id === guild.ownerId) {
    throw new RoleInputError('You cannot manage the server owner.');
  }
  // Non-admin Manage Roles and prefix invocations retain their original checks.
  // An authorized staff slash invocation delegates only the allowlisted
  // roles, regardless of the staff member's native permissions or rank.
  if (!privileged && !staffDelegated) {
    if (actor.roles.highest.comparePositionTo(role) <= 0) {
      throw new RoleInputError('You can only manage roles below your highest role.');
    }
    if (target.id !== actor.id && actor.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
      throw new RoleInputError('You cannot manage this member because of role hierarchy.');
    }
    // Do not let TigerBot grant permissions its requester does not possess.
    if (!actor.permissions.has(role.permissions.bitfield)) {
      throw new RoleInputError('This role has permissions that you do not have.');
    }
  }
}

export function buildRoleLogEmbed(event) {
  const added = ['give', 'tempgive', 'tempupdate', 'permanent'].includes(event.type);
  const title = {
    give: '✅ Role Given', remove: '❌ Role Removed', tempgive: '⏳ Temporary Role Given',
    tempupdate: '⏳ Temporary Role Updated', tempremove: '❌ Temporary Role Removed',
    permanent: '✅ Role Made Permanent', expired: '⌛ Temporary Role Expired',
  }[event.type] || 'Role Updated';
  const fields = [
    { name: 'Member', value: `<@${event.userId}> (\`${event.userId}\`)`, inline: true },
    { name: added ? 'Given by' : 'Removed by', value: event.actorId ? `<@${event.actorId}> (\`${event.actorId}\`)` : 'Unknown (Discord audit log)', inline: true },
    { name: 'Role', value: `<@&${event.roleId}> (\`${event.roleId}\`)`, inline: false },
    { name: 'Assignment', value: event.expiresAt ? 'Temporary' : 'Permanent', inline: true },
  ];
  if (event.expiresAt) {
    const seconds = Math.floor(event.expiresAt / 1000);
    if (event.durationMs) fields.push({ name: 'Duration', value: durationLabel(event.durationMs), inline: true });
    fields.push({ name: event.type === 'expired' ? 'Expired at' : ['remove', 'tempremove'].includes(event.type) ? 'Original expiry' : 'Expires at',
      value: `<t:${seconds}:F> (<t:${seconds}:R>)`, inline: false });
  }
  if (event.originalActor && event.originalActor !== event.actorId) {
    fields.push({ name: 'Originally assigned by', value: `<@${event.originalActor}>`, inline: true });
  }
  if (event.source) fields.push({ name: 'Source', value: event.source.slice(0, 1024), inline: false });
  if (event.note) fields.push({ name: 'Details', value: event.note.slice(0, 1024), inline: false });
  return { title, color: added ? 0x57f287 : 0xed4245, fields,
    timestamp: new Date(event.at).toISOString(), footer: { text: 'TigerBot • Role Management' } };
}

// Short-lived, one-use selections. A restart invalidates any old dropdown.
export class RoleSelectionSessions {
  constructor() { this.sessions = new Map(); }
  create(data) {
    for (const [id, session] of this.sessions) if (session.validUntil <= Date.now()) this.sessions.delete(id);
    const id = randomUUID().replaceAll('-', '');
    this.sessions.set(id, { ...data, validUntil: Date.now() + 5 * 60_000 });
    return id;
  }
  take(id, actorId, guildId) {
    const session = this.sessions.get(id);
    if (!session || session.validUntil <= Date.now()) {
      this.sessions.delete(id);
      throw new RoleInputError('This role selection expired. Run the command again.');
    }
    if (session.actorId !== actorId || session.guildId !== guildId) {
      throw new RoleInputError('This role selection is not yours.');
    }
    this.sessions.delete(id);
    return session;
  }
}
export const roleSelectionSessions = new RoleSelectionSessions();

export class AllowedRoleService {
  constructor(logger = console) {
    this.logger = logger;
    this.locks = new Map();
    this.timer = null;
  }
  targetGuild(guild) {
    return Boolean(guild?.channels?.cache?.has(ROLE_LOG_CHANNEL_ID) ||
      STAFF_ACTIVITY_ROLES.some(id => guild?.roles?.cache?.has(id)) || ALLOWED_ROLE_IDS.some(id => guild?.roles?.cache?.has(id)));
  }
  key(guild) { return `allowed_role_management_v1_${guild.id}`; }
  async read(guild) {
    const db = guild.client.db;
    const stored = typeof db.getDurable === 'function' ? await db.getDurable(this.key(guild)) : await db.get(this.key(guild));
    if (!stored) return { temporary: {}, pending: {}, outbox: [], sent: [] };
    if (!stored.temporary || !stored.pending || !Array.isArray(stored.outbox) || !Array.isArray(stored.sent)) {
      throw new Error('Role management storage is malformed; refusing to reset it.');
    }
    return structuredClone(stored);
  }
  async save(guild, state) {
    if (await guild.client.db.set(this.key(guild), structuredClone(state)) === false) throw new Error('Role management storage write failed');
  }
  lock(guild, task) {
    const previous = this.locks.get(guild.id) || Promise.resolve();
    const next = previous.catch(() => {}).then(task);
    this.locks.set(guild.id, next);
    return next.finally(() => { if (this.locks.get(guild.id) === next) this.locks.delete(guild.id); });
  }
  async fetchMember(guild, userId) {
    try { return await guild.members.fetch({ user: userId, force: true }); }
    catch (error) { if (Number(error?.code) === 10007) return null; throw error; }
  }
  async fetchRole(guild, roleId) {
    try { return await guild.roles.fetch(roleId); }
    catch (error) { if (Number(error?.code) === 10011) return null; throw error; }
  }
  // Membership is checked on the executor, never on the recipient or assigned role.
  async logActor(guild, actorId) {
    if (!actorId || actorId === guild.client.user.id) return null;
    try { return await this.fetchMember(guild, actorId); }
    catch (error) {
      this.logger.error('Could not verify role-change executor; skipping staff log:', error);
      return null;
    }
  }
  markProcessed(state, id) {
    if (!state.sent.includes(id)) state.sent.push(id);
    state.sent = state.sent.slice(-4000);
  }
  addLog(state, event) {
    if (state.sent.includes(event.id) || state.outbox.some(item => item.id === event.id)) return;
    if (event.staffActor === true) state.outbox.push(event);
    else this.markProcessed(state, event.id); // Preserve idempotency even for silent actions.
  }
  async flush(guild, state) {
    if (!state.outbox.length) return;
    const channel = guild.channels.cache.get(ROLE_LOG_CHANNEL_ID) ||
      await guild.channels.fetch(ROLE_LOG_CHANNEL_ID).catch(() => null);
    if (!channel?.isTextBased() || typeof channel.send !== 'function' || channel.guildId !== guild.id) return;
    while (state.outbox.length) {
      const event = state.outbox[0];
      try {
        // Old queued events predate the executor filter. Never deliver an
        // unverified or automated log; new events retain action-time eligibility.
        if (event.staffActor !== true &&
            (event.staffActor === false || !isStaffActor(guild, await this.logActor(guild, event.actorId)))) {
          state.outbox.shift();
          this.markProcessed(state, event.id);
          await this.save(guild, state);
          continue;
        }
        await channel.send({ embeds: [buildRoleLogEmbed(event)], allowedMentions: { parse: [] },
          nonce: createHash('sha256').update(event.id).digest('hex').slice(0, 24), enforceNonce: true });
        state.outbox.shift();
        this.markProcessed(state, event.id);
        await this.save(guild, state);
      } catch (error) {
        this.logger.error('Role log delivery failed; will retry:', error);
        break;
      }
    }
  }
  // The durable intent is written before Discord is changed. On restart the
  // actual membership is checked before applying or finalizing that intent.
  async finish(guild, state, op) {
    const key = pairKey(op.userId, op.roleId);
    if (!roleAllowed(op.roleId) || !ROLE_ACTIONS.includes(op.action)) {
      delete state.pending[key];
      await this.save(guild, state);
      return false;
    }
    const member = await this.fetchMember(guild, op.userId);
    const role = await this.fetchRole(guild, op.roleId);
    const held = Boolean(member?.roles.cache.has(op.roleId));
    const adding = ['give', 'tempgive'].includes(op.action);
    if (op.action === 'tempgive' && op.expiresAt <= Date.now()) {
      if (held) {
        if (!role?.editable) throw new Error('Cannot remove expired temporary role yet');
        await member.roles.remove(op.roleId, `${ROLE_AUDIT_PREFIX} Temporary role expired`);
      }
      delete state.temporary[key];
      delete state.pending[key];
      this.markProcessed(state, op.id); // Automatic expiration is not a staff action.
      await this.save(guild, state);
      return true;
    }
    if (!role || (!member && adding)) {
      delete state.pending[key];
      if (!role || !member) delete state.temporary[key];
      await this.save(guild, state);
      return false;
    }
    if (held !== adding) {
      const actor = await this.fetchMember(guild, op.actorId);
      try { assertRoleAccess(guild, actor, member, role, op.delegated); }
      catch (error) {
        if (!(error instanceof RoleInputError) || error.retryable) throw error;
        // Do not retry a new role change if the requester lost permission.
        delete state.pending[key];
        await this.save(guild, state);
        return false;
      }
      // Refresh eligibility before a retried mutation; persist it before the
      // Discord call so recovery can retain the original executor decision.
      op.staffActor = isStaffActor(guild, actor);
      await this.save(guild, state);
      const text = `${ROLE_AUDIT_PREFIX} ${op.action} by ${op.actorId}`;
      if (adding) await member.roles.add(op.roleId, text);
      else await member.roles.remove(op.roleId, text);
    }
    if (op.action === 'tempgive') {
      state.temporary[key] = { userId: op.userId, roleId: op.roleId, grantedBy: op.actorId,
        grantedAt: op.at, expiresAt: op.expiresAt, durationMs: op.durationMs, operationId: op.id };
    } else {
      delete state.temporary[key];
    }
    delete state.pending[key];
    if (typeof op.staffActor !== 'boolean') {
      op.staffActor = isStaffActor(guild, await this.logActor(guild, op.actorId));
    }
    this.addLog(state, op);
    await this.save(guild, state);
    if (op.staffActor) await guild.client.teamStats?.record(guild, op.actorId,
      op.type === 'tempremove' ? 'tempremove' : op.action, op.id);
    return true;
  }

  async change(guild, details) {
    if (!this.targetGuild(guild) || !ROLE_ACTIONS.includes(details.action) || !roleAllowed(details.roleId)) {
      throw new RoleInputError('This role action is not allowed.');
    }
    return this.lock(guild, async () => {
      const state = await this.read(guild);
      const key = pairKey(details.userId, details.roleId);
      if (state.sent.includes(details.id) || state.outbox.some(event => event.id === details.id)) {
        return { alreadyRecorded: true, logQueued: state.outbox.some(event => event.id === details.id) };
      }
      if (state.pending[key]) throw new RoleInputError('A previous role change is still pending. Try again shortly.');
      const [actor, member, role] = await Promise.all([
        this.fetchMember(guild, details.actorId), this.fetchMember(guild, details.userId), this.fetchRole(guild, details.roleId),
      ]);
      assertRoleAccess(guild, actor, member, role, details.delegated);
      const temporary = state.temporary[key];
      const held = member.roles.cache.has(details.roleId);
      const at = Date.now();
      let type = details.action;
      let expiresAt = null;
      let durationMs = null;
      if (details.action === 'give') {
        if (held && !temporary) throw new RoleInputError('This member already has that permanent role.');
        if (temporary) type = 'permanent';
      } else if (details.action === 'tempgive') {
        if (!Number.isSafeInteger(details.durationMs) || details.durationMs < 1000 || details.durationMs > MAX_DURATION) {
          throw new RoleInputError('Invalid temporary-role duration.');
        }
        if (held && !temporary) throw new RoleInputError('This member already has that role permanently. Remove it first if you want a temporary assignment.');
        if (temporary && held) type = 'tempupdate';
        durationMs = details.durationMs;
        expiresAt = at + durationMs;
      } else {
        if (details.action === 'tempremove' && !temporary) throw new RoleInputError('That role is not a tracked temporary assignment.');
        if (!held && !temporary) throw new RoleInputError('This member does not have that role.');
        if (temporary) {
          type = 'tempremove';
          expiresAt = temporary.expiresAt;
          durationMs = temporary.durationMs;
        }
      }
      const op = { ...details, type, at, expiresAt, durationMs,
        originalActor: temporary?.grantedBy, source: 'TigerBot command', staffActor: isStaffActor(guild, actor) };
      state.pending[key] = op;
      await this.save(guild, state);
      try {
        const applied = await this.finish(guild, state, op);
        if (!applied) throw new RoleInputError('The role or permissions changed before I could complete the action.');
      } catch (error) {
        if (error instanceof RoleInputError && !error.retryable) throw error;
        this.logger.error('Role change pending; will retry:', error);
        return { pending: true, event: op };
      }
      await this.flush(guild, state);
      return { event: op, logSkipped: !op.staffActor, logQueued: state.outbox.some(event => event.id === op.id) };
    });
  }

  async expire(guild, state, key, temporary) {
    if (!roleAllowed(temporary.roleId)) {
      delete state.temporary[key];
      await this.save(guild, state);
      return;
    }
    const member = await this.fetchMember(guild, temporary.userId);
    const role = await this.fetchRole(guild, temporary.roleId);
    const held = Boolean(member?.roles.cache.has(temporary.roleId));
    if (held && role) {
      if (!role.editable) throw new Error('Cannot remove expired role: role not editable');
      await member.roles.remove(temporary.roleId, `${ROLE_AUDIT_PREFIX} Temporary role expired`);
    }
    delete state.temporary[key];
    // Timers still remove expired assignments, without a staff-action log.
    await this.save(guild, state);
  }

  async reconcile(guild) {
    if (!this.targetGuild(guild)) return;
    await this.lock(guild, async () => {
      const state = await this.read(guild);
      for (const op of Object.values(state.pending)) {
        try { await this.finish(guild, state, op); }
        catch (error) { this.logger.error('Pending role change will retry:', error); }
      }
      for (const [key, temporary] of Object.entries(state.temporary)) {
        if (state.pending[key] || temporary.expiresAt > Date.now()) continue;
        try { await this.expire(guild, state, key, temporary); }
        catch (error) { this.logger.error('Temporary role expiration will retry:', error); }
      }
      await this.flush(guild, state);
    });
  }

  // Log every role in native Discord audit entries, but only for verified
  // human Staff Team executors. Always reconcile tracked temporary assignments,
  // including silent changes by non-staff and bots.
  async audit(entry, guild) {
    if (!this.targetGuild(guild) || entry.action !== 25) return;
    const actorId = entry.executorId || entry.executor?.id;
    if (actorId === guild.client.user.id && entry.reason?.startsWith(ROLE_AUDIT_PREFIX)) return;
    const userId = entry.targetId || entry.target?.id;
    if (!userId) return;
    const changes = (entry.changes || []).flatMap(change =>
      ['$add', '$remove'].includes(change.key) && Array.isArray(change.new ?? change.old)
        ? (change.new ?? change.old).filter(role => typeof role?.id === 'string').map(role => ({ roleId: role.id, added: change.key === '$add' })) : []);
    if (!changes.length) return;
    await this.lock(guild, async () => {
      const state = await this.read(guild);
      const executor = await this.logActor(guild, actorId);
      let staffActor = isStaffActor(guild, executor);
      // Reconstruct rank membership before a self-edit, including multi-role changes.
      if (executor && !executor.user?.bot && actorId === userId && actorId !== guild.client.user.id) {
        staffActor = STAFF_ACTIVITY_ROLES.some(id => {
          const change = changes.find(item => item.roleId === id);
          return change ? !change.added : executor.roles.cache.has(id);
        });
      }
      for (const { roleId, added } of changes) {
        const id = `audit:${entry.id}:${roleId}:${added}`;
        if (state.sent.includes(id) || state.outbox.some(event => event.id === id)) continue;
        const key = pairKey(userId, roleId);
        const at = entry.createdTimestamp || Date.now();
        const recorded = state.temporary[key];
        const temporary = recorded && at >= recorded.grantedAt ? recorded : null;
        if (temporary) delete state.temporary[key];
        const type = added ? 'give' : temporary ? 'tempremove' : 'remove';
        if (staffActor) await guild.client.teamStats?.record(guild, actorId, type, id, null, executor);
        this.addLog(state, {
          id, type, userId, roleId, actorId, at,
          expiresAt: !added ? temporary?.expiresAt : null, durationMs: !added ? temporary?.durationMs : null,
          originalActor: temporary?.grantedBy, source: 'Discord audit log (external action)', staffActor,
          note: entry.reason || undefined,
        });
      }
      await this.save(guild, state);
      await this.flush(guild, state);
    }).catch(error => this.logger.error('External allowed-role audit log failed:', error));
  }

  async onMemberJoin(member) {
    const guild = member.guild;
    if (!this.targetGuild(guild)) return;
    await this.lock(guild, async () => {
      const state = await this.read(guild);
      for (const [key, temporary] of Object.entries(state.temporary)) {
        if (!roleAllowed(temporary.roleId) || temporary.userId !== member.id || state.pending[key]) continue;
        if (temporary.expiresAt <= Date.now()) {
          await this.expire(guild, state, key, temporary);
        } else if (!member.roles.cache.has(temporary.roleId)) {
          const role = await this.fetchRole(guild, temporary.roleId);
          if (role?.editable) {
            await member.roles.add(temporary.roleId, `${ROLE_AUDIT_PREFIX} Restore temporary role on rejoin`);
            // Automatic restoration is not a staff action.
          }
        }
      }
      await this.flush(guild, state);
    }).catch(error => this.logger.error('Temporary role rejoin sync failed:', error));
  }

  start(client) {
    if (this.timer) return;
    const tick = async () => {
      try {
        for (const guild of client.guilds.cache.values()) {
          if (guild.available && this.targetGuild(guild)) await this.reconcile(guild).catch(error => this.logger.error('Role reconciliation failed:', error));
        }
      } finally {
        this.timer = setTimeout(tick, 5000);
        this.timer.unref?.();
      }
    };
    this.timer = setTimeout(tick, 0);
    this.timer.unref?.();
  }
}
export const allowedRoleService = new AllowedRoleService();
