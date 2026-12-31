import { PermissionFlagsBits } from 'discord.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOWED_ROLE_IDS, ROLE_LOG_CHANNEL_ID, ROLE_LOG_STAFF_ID, ROLE_AUDIT_PREFIX, AllowedRoleService, RoleInputError,
  RoleSelectionSessions, parseRoleDuration, buildRoleLogEmbed,
} from '../src/services/allowedRoleService.js';

const actorId = '111111111111111111';
const userId = '222222222222222222';
const botId = '333333333333333333';
const guildOwner = '444444444444444444';
const roleId = ALLOWED_ROLE_IDS[0];
const unrelated = '555555555555555555';
const logger = { error() {} };
const pos = position => ({ position, comparePositionTo(other) { return position - other.position; } });
function mock() {
  const db = new Map(), messages = [], mutations = [];
  let denyLog = false, denyRoles = false, denyDb = false, actorManage = true;
  const guild = {
    id: 'guild', ownerId: guildOwner, available: true,
    client: { user: { id: botId }, db: {
      async get(key) { return db.has(key) ? structuredClone(db.get(key)) : null; },
      async set(key, value) { if (denyDb) throw new Error('database unavailable'); db.set(key, structuredClone(value)); return true; },
    } },
    roles: { cache: new Map(), async fetch(id) { return this.cache.get(id) || null; } },
    members: { cache: new Map(), async fetch({ user }) { return this.cache.get(user) || null; } },
    channels: { cache: new Map(), async fetch(id) { return this.cache.get(id) || null; } },
  };
  const makeRole = (id, position) => ({ id, guild, position, managed: false, editable: true, permissions: { bitfield: 0n } });
  for (const id of ALLOWED_ROLE_IDS) guild.roles.cache.set(id, makeRole(id, 2));
  guild.roles.cache.set(unrelated, makeRole(unrelated, 1));
  guild.roles.cache.set(ROLE_LOG_STAFF_ID, makeRole(ROLE_LOG_STAFF_ID, 3));
  const makeMember = (id, position) => ({ id, guild, permissions: { has(value) { return id !== actorId || (actorManage && value !== PermissionFlagsBits.Administrator); } },
    roles: { highest: pos(position), cache: new Map(),
      async add(id) { if (denyRoles) throw new Error('Discord unavailable'); mutations.push(['add', id]); this.cache.set(id, guild.roles.cache.get(id)); },
      async remove(id) { if (denyRoles) throw new Error('Discord unavailable'); mutations.push(['remove', id]); this.cache.delete(id); },
    },
  });
  const actor = makeMember(actorId, 10), target = makeMember(userId, 1), bot = makeMember(botId, 20);
  guild.members.cache.set(actorId, actor); guild.members.cache.set(userId, target); guild.members.cache.set(botId, bot); guild.members.me = bot;
  actor.roles.cache.set(ROLE_LOG_STAFF_ID, guild.roles.cache.get(ROLE_LOG_STAFF_ID));
  bot.user = { bot: true };
  actor.user = { bot: false };
  target.roles.cache.set(unrelated, guild.roles.cache.get(unrelated));
  guild.channels.cache.set(ROLE_LOG_CHANNEL_ID, { guildId: guild.id, isTextBased: () => true,
    async send(payload) { if (denyLog) throw new Error('no channel access'); messages.push(payload); },
  });
  return { guild, actor, target, bot, messages, mutations, db,
    denyLog: value => { denyLog = value; }, denyRoles: value => { denyRoles = value; },
    denyDb: value => { denyDb = value; }, actorManage: value => { actorManage = value; } };
}
function action(id, name, extra = {}) {
  return { id, action: name, userId, actorId, roleId, ...extra };
}

test('exact configured allowed roles and duration parser', () => {
  assert.deepEqual(ALLOWED_ROLE_IDS, [
    '1572739717349380106', '1572736966326231101', '1529641819040645341',
    '1580003875375550595', '1513948994898759911', '1571057203388092566',
    '1571059236790599740', '1508954719006232806', '1585461267785846784',
    '1580083020491132948', '1517558142584754317', '1517558214277861496',
    '1517558319244382320', '1517560917393539212', '1517561188152774666',
    '1517561240208146472',
  ]);
  assert.equal(parseRoleDuration('2h'), 7200000);
  assert.equal(parseRoleDuration('1.5h'), 5400000);
  assert.equal(parseRoleDuration('7d'), 604800000);
  assert.equal(parseRoleDuration('1w'), 604800000);
  for (const text of ['0s', '-1h', '366d', 'hello', '1ms']) assert.throws(() => parseRoleDuration(text), RoleInputError);
});

test('dropdown is bound to invoker and guild, one use only', () => {
  const sessions = new RoleSelectionSessions();
  const token = sessions.create({ actorId, guildId: 'guild', action: 'give', userId });
  assert.throws(() => sessions.take(token, userId, 'guild'), RoleInputError);
  assert.throws(() => sessions.take(token, actorId, 'other'), RoleInputError);
  assert.equal(sessions.take(token, actorId, 'guild').userId, userId);
  assert.throws(() => sessions.take(token, actorId, 'guild'), RoleInputError);
});

test('give and remove only an approved role with correct actor, member and log', async () => {
  const m = mock(), service = new AllowedRoleService(logger);
  const give = await service.change(m.guild, action('1', 'give'));
  assert.equal(give.event.type, 'give');
  assert.ok(m.target.roles.cache.has(roleId));
  const remove = await service.change(m.guild, action('2', 'remove'));
  assert.equal(remove.event.type, 'remove');
  assert.ok(!m.target.roles.cache.has(roleId));
  assert.ok(m.target.roles.cache.has(unrelated));
  assert.equal(m.messages.length, 2);
  const fields = m.messages[0].embeds[0].fields.map(f => f.value).join(' ');
  for (const id of [roleId, actorId, userId]) assert.match(fields, new RegExp(id));
  assert.deepEqual(m.messages[0].allowedMentions, { parse: [] });
  await assert.rejects(service.change(m.guild, action('3', 'give', { roleId: unrelated })), RoleInputError);
  assert.equal(m.messages.length, 2);
});

test('permission, member hierarchy, role hierarchy and bot manageability checked at selection', async () => {
  const m = mock(), service = new AllowedRoleService(logger);
  m.actorManage(false);
  await assert.rejects(service.change(m.guild, action('1', 'give')), RoleInputError);
  m.actorManage(true);
  m.actor.roles.highest = pos(2);
  await assert.rejects(service.change(m.guild, action('2', 'give')), RoleInputError);
  m.actor.roles.highest = pos(10); m.target.roles.highest = pos(10);
  await assert.rejects(service.change(m.guild, action('3', 'give')), RoleInputError);
  m.target.roles.highest = pos(1); m.guild.roles.cache.get(roleId).editable = false;
  await assert.rejects(service.change(m.guild, action('4', 'give')), RoleInputError);
  assert.equal(m.mutations.length, 0);
});

test('temp expiry survives restart, removes only selected role, and stays silent', async () => {
  const m = mock(), service = new AllowedRoleService(logger);
  const result = await service.change(m.guild, action('1', 'tempgive', { durationMs: 1000 }));
  assert.ok(m.target.roles.cache.has(roleId));
  assert.equal(result.event.durationMs, 1000);
  assert.ok(result.event.expiresAt > Date.now());
  const state = await service.read(m.guild);
  const key = userId + ':' + roleId;
  state.temporary[key].expiresAt = Date.now() - 1;
  await service.save(m.guild, state);
  const restarted = new AllowedRoleService(logger);
  await restarted.reconcile(m.guild);
  assert.ok(!m.target.roles.cache.has(roleId));
  assert.ok(m.target.roles.cache.has(unrelated));
  assert.equal(m.messages.length, 1);
  assert.equal(Object.keys((await restarted.read(m.guild)).temporary).length, 0);
  await restarted.reconcile(m.guild);
  assert.equal(m.messages.length, 1);
});

test('temporary removal cancels timer; permanent give converts a temporary role; temp cannot overwrite permanent', async () => {
  const m = mock(), service = new AllowedRoleService(logger);
  await service.change(m.guild, action('1', 'tempgive', { durationMs: 60000 }));
  await service.change(m.guild, action('2', 'tempremove'));
  assert.ok(!m.target.roles.cache.has(roleId));
  assert.equal(Object.keys((await service.read(m.guild)).temporary).length, 0);
  await service.change(m.guild, action('3', 'tempgive', { durationMs: 60000 }));
  const permanent = await service.change(m.guild, action('4', 'give'));
  assert.equal(permanent.event.type, 'permanent');
  assert.equal(Object.keys((await service.read(m.guild)).temporary).length, 0);
  assert.ok(m.target.roles.cache.has(roleId));
  await assert.rejects(service.change(m.guild, action('5', 'tempgive', { durationMs: 60000 })), RoleInputError);
  await assert.rejects(service.change(m.guild, action('6', 'tempremove')), RoleInputError);
});

test('same timed role can be extended without duplicate role addition', async () => {
  const m = mock(), service = new AllowedRoleService(logger);
  const first = await service.change(m.guild, action('1', 'tempgive', { durationMs: 60000 }));
  const second = await service.change(m.guild, action('2', 'tempgive', { durationMs: 120000 }));
  assert.equal(second.event.type, 'tempupdate');
  assert.ok(second.event.expiresAt > first.event.expiresAt);
  assert.equal(m.mutations.length, 1);
});

test('failed log is durable, failed Discord role operation recovers after restart', async () => {
  const m = mock(), service = new AllowedRoleService(logger);
  m.denyRoles(true);
  const pending = await service.change(m.guild, action('1', 'tempgive', { durationMs: 60000 }));
  assert.equal(pending.pending, true); assert.equal(m.messages.length, 0);
  m.denyRoles(false); m.denyLog(true);
  const restarted = new AllowedRoleService(logger);
  await restarted.reconcile(m.guild);
  assert.ok(m.target.roles.cache.has(roleId));
  assert.equal(Object.keys((await restarted.read(m.guild)).temporary).length, 1);
  assert.equal(m.messages.length, 0);
  m.denyLog(false);
  await restarted.reconcile(m.guild); await restarted.reconcile(m.guild);
  assert.equal(m.messages.length, 1);
});

test('aborted DB write never changes member roles', async () => {
  const m = mock(), service = new AllowedRoleService(logger);
  m.denyDb(true);
  await assert.rejects(service.change(m.guild, action('1', 'give')));
  assert.ok(!m.target.roles.cache.has(roleId));
  assert.equal(m.messages.length, 0);
});

test('staff audit logs every changed role, cancels removed timers, skips own bot duplicates', async () => {
  const m = mock(), service = new AllowedRoleService(logger);
  await service.change(m.guild, action('1', 'tempgive', { durationMs: 60000 }));
  await service.audit({ action: 25, id: 'same', executorId: botId, reason: ROLE_AUDIT_PREFIX + ' tempgive',
    targetId: userId, changes: [{ key: '$add', new: [{ id: roleId }] }] }, m.guild);
  assert.equal(m.messages.length, 1);
  m.target.roles.cache.delete(roleId);
  const entry = { action: 25, id: 'external', executorId: actorId, targetId: userId, createdTimestamp: Date.now(),
    changes: [{ key: '$remove', new: [{ id: roleId }, { id: unrelated }] }] };
  await service.audit(entry, m.guild); await service.audit(entry, m.guild);
  assert.equal(m.messages.length, 3);
  assert.equal(Object.keys((await service.read(m.guild)).temporary).length, 0);
  assert.match(m.messages[1].embeds[0].title, /Temporary Role Removed/);
  assert.ok(m.messages[2].embeds[0].fields.some(f => f.name === 'Role' && f.value.includes(unrelated)));
  await service.audit({ ...entry, id: 'outside-add', changes: [{ key: '$add', new: [{ id: unrelated }] }] }, m.guild);
  assert.equal(m.messages.length, 4);
  assert.match(m.messages[3].embeds[0].title, /Role Given/);
});

test('expiry panel shows duration, original expiry and staff attribution', () => {
  const embed = buildRoleLogEmbed({ type: 'tempgive', id: '1', userId, actorId, roleId,
    at: Date.now(), expiresAt: Date.now() + 3600000, durationMs: 3600000 });
  assert.equal(embed.fields.find(f => f.name === 'Duration').value, '1h');
  assert.match(embed.fields.find(f => f.name === 'Expires at').value, /<t:/);
});

test('pending role cannot be applied after staff lose permission', async () => {
  const m = mock(), service = new AllowedRoleService(logger);
  m.denyRoles(true);
  await service.change(m.guild, action('1', 'give'));
  m.actorManage(false); m.denyRoles(false);
  await service.reconcile(m.guild);
  assert.ok(!m.target.roles.cache.has(roleId));
  assert.equal(Object.keys((await service.read(m.guild)).pending).length, 0);
  assert.equal(m.messages.length, 0);
});

test('newly approved role supports all four staff role commands', async () => {
  const m = mock(), service = new AllowedRoleService(logger);
  const roleId = '1508954719006232806';
  await service.change(m.guild, action('new-1', 'give', { roleId }));
  assert.ok(m.target.roles.cache.has(roleId));
  await service.change(m.guild, action('new-2', 'remove', { roleId }));
  assert.ok(!m.target.roles.cache.has(roleId));
  await service.change(m.guild, action('new-3', 'tempgive', { roleId, durationMs: 60000 }));
  assert.ok(m.target.roles.cache.has(roleId));
  await service.change(m.guild, action('new-4', 'tempremove', { roleId }));
  assert.ok(!m.target.roles.cache.has(roleId));
  assert.equal(Object.keys((await service.read(m.guild)).temporary).length, 0);
  assert.equal(m.messages.length, 4);
  assert.ok(m.messages.every(message => message.embeds[0].fields.some(field => field.name === 'Role' && field.value.includes(roleId))));
});

test('non-staff command actions still work, stay silent, and are idempotent', async () => {
  const m = mock(), service = new AllowedRoleService(logger);
  m.actor.roles.cache.delete(ROLE_LOG_STAFF_ID);
  // The recipient's staff role must not make the executor eligible.
  m.target.roles.cache.set(ROLE_LOG_STAFF_ID, m.guild.roles.cache.get(ROLE_LOG_STAFF_ID));
  const result = await service.change(m.guild, action('silent', 'give'));
  assert.equal(result.logSkipped, true);
  assert.equal(result.logQueued, false);
  assert.ok(m.target.roles.cache.has(roleId));
  assert.equal(m.messages.length, 0);
  assert.equal((await service.change(m.guild, action('silent', 'give'))).alreadyRecorded, true);
  await service.change(m.guild, action('silent-remove', 'remove'));
  assert.ok(!m.target.roles.cache.has(roleId));
  assert.equal(m.messages.length, 0);
});

test('audit verifies executor membership only; nonstaff and bots stay silent while temp tracking is reconciled', async () => {
  const m = mock(), service = new AllowedRoleService(logger);
  await service.change(m.guild, action('temp', 'tempgive', { durationMs: 60000 }));
  m.actor.roles.cache.delete(ROLE_LOG_STAFF_ID);
  m.target.roles.cache.set(ROLE_LOG_STAFF_ID, m.guild.roles.cache.get(ROLE_LOG_STAFF_ID));
  m.target.roles.cache.delete(roleId);
  const entry = { action: 25, id: 'nonstaff', executorId: actorId, targetId: userId, createdTimestamp: Date.now(),
    changes: [{ key: '$remove', new: [{ id: roleId }, { id: unrelated }] }] };
  await service.audit(entry, m.guild);
  assert.equal(Object.keys((await service.read(m.guild)).temporary).length, 0);
  await service.audit({ ...entry, id: 'unknown', executorId: undefined }, m.guild);
  await service.audit({ ...entry, id: 'unavailable', executorId: unrelated }, m.guild);
  m.bot.roles.cache.set(ROLE_LOG_STAFF_ID, m.guild.roles.cache.get(ROLE_LOG_STAFF_ID));
  await service.audit({ ...entry, id: 'bot', executorId: botId }, m.guild);
  m.actor.user.bot = true;
  m.actor.roles.cache.set(ROLE_LOG_STAFF_ID, m.guild.roles.cache.get(ROLE_LOG_STAFF_ID));
  await service.audit({ ...entry, id: 'otherbot' }, m.guild);
  assert.equal(m.messages.length, 1);
});

test('self-removal of staff role logs based on previous membership; self-grant does not', async () => {
  const m = mock(), service = new AllowedRoleService(logger);
  m.actor.roles.cache.delete(ROLE_LOG_STAFF_ID);
  const entry = { action: 25, id: 'self-remove', executorId: actorId, targetId: actorId,
    createdTimestamp: Date.now(), changes: [{ key: '$remove', new: [{ id: ROLE_LOG_STAFF_ID }, { id: unrelated }] }] };
  await service.audit(entry, m.guild);
  assert.equal(m.messages.length, 2);
  m.actor.roles.cache.set(ROLE_LOG_STAFF_ID, m.guild.roles.cache.get(ROLE_LOG_STAFF_ID));
  await service.audit({ ...entry, id: 'self-add', changes: [{ key: '$add', new: [{ id: ROLE_LOG_STAFF_ID }] }] }, m.guild);
  assert.equal(m.messages.length, 2);
});

test('automatic temporary role restoration on rejoin stays silent', async () => {
  const m = mock(), service = new AllowedRoleService(logger);
  await service.change(m.guild, action('temp', 'tempgive', { durationMs: 60000 }));
  m.target.roles.cache.delete(roleId);
  await service.onMemberJoin(m.target);
  assert.ok(m.target.roles.cache.has(roleId));
  assert.equal(m.messages.length, 1);
});

test('queued staff logs survive membership changes, while legacy nonstaff and automatic logs are discarded', async () => {
  const m = mock(), service = new AllowedRoleService(logger);
  m.denyLog(true);
  await service.change(m.guild, action('staff', 'give'));
  const state = await service.read(m.guild);
  const { staffActor, ...legacy } = state.outbox[0];
  state.outbox.unshift(
    { ...legacy, id: 'legacy-nonstaff', actorId: userId },
    { ...legacy, id: 'legacy-auto', actorId: botId, type: 'expired', source: 'Automatic expiration' },
  );
  await service.save(m.guild, state);
  m.actor.roles.cache.delete(ROLE_LOG_STAFF_ID);
  m.denyLog(false);
  await new AllowedRoleService(logger).reconcile(m.guild);
  assert.equal(m.messages.length, 1);
  assert.equal((await service.read(m.guild)).outbox.length, 0);
});

test('Discord-authorized staff can manage every approved role without native Manage Roles, permission bits or requester hierarchy', async () => {
  const m = mock(), service = new AllowedRoleService(logger);
  m.actorManage(false);
  m.actor.roles.highest = pos(1);
  m.target.roles.highest = pos(10);
  for (const roleId of ALLOWED_ROLE_IDS) {
    m.guild.roles.cache.get(roleId).permissions.bitfield = 64n;
    await service.change(m.guild, action(roleId + '-give', 'give', { roleId, delegated: true }));
    assert.ok(m.target.roles.cache.has(roleId));
    await service.change(m.guild, action(roleId + '-remove', 'remove', { roleId, delegated: true }));
    assert.ok(!m.target.roles.cache.has(roleId));
    await service.change(m.guild, action(roleId + '-temp', 'tempgive', { roleId, delegated: true, durationMs: 60000 }));
    assert.ok(m.target.roles.cache.has(roleId));
    await service.change(m.guild, action(roleId + '-tempremove', 'tempremove', { roleId, delegated: true }));
    assert.ok(!m.target.roles.cache.has(roleId));
  }
  assert.equal(m.messages.length, ALLOWED_ROLE_IDS.length * 4);
  assert.equal(Object.keys((await service.read(m.guild)).temporary).length, 0);
});

test('delegation still requires current staff membership, an approved role and an editable bot role', async () => {
  const m = mock(), service = new AllowedRoleService(logger);
  m.actorManage(false);
  await assert.rejects(service.change(m.guild, action('unrelated', 'give', { roleId: unrelated, delegated: true })), RoleInputError);
  const role = m.guild.roles.cache.get(roleId);
  role.editable = false;
  await assert.rejects(service.change(m.guild, action('bot-hierarchy', 'give', { delegated: true })), RoleInputError);
  role.editable = true;
  m.actor.roles.cache.delete(ROLE_LOG_STAFF_ID);
  await assert.rejects(service.change(m.guild, action('not-staff', 'give', { delegated: true })), RoleInputError);
  assert.equal(m.mutations.length, 0);
});

test('delegated recovery drops a pending role change after staff access is revoked', async () => {
  const m = mock(), service = new AllowedRoleService(logger);
  m.actorManage(false); m.denyRoles(true);
  assert.equal((await service.change(m.guild, action('pending-delegated', 'give', { delegated: true }))).pending, true);
  m.actor.roles.cache.delete(ROLE_LOG_STAFF_ID);
  m.denyRoles(false);
  await new AllowedRoleService(logger).reconcile(m.guild);
  assert.ok(!m.target.roles.cache.has(roleId));
  assert.equal(Object.keys((await service.read(m.guild)).pending).length, 0);
});

test('admin can assign configured roles above their rank while bot restrictions still apply', async () => {
  const m = mock(), service = new AllowedRoleService(logger);
  m.actor.permissions.has = value => value === PermissionFlagsBits.Administrator;
  m.actor.roles.highest = pos(1);
  await service.change(m.guild, action('admin1', 'give'));
  assert.ok(m.target.roles.cache.has(roleId));
  m.guild.roles.cache.get(roleId).editable = false;
  await assert.rejects(service.change(m.guild, action('admin2', 'remove')), RoleInputError);
});
