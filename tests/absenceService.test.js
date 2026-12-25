import test from 'node:test';
import assert from 'node:assert/strict';
import { ABSENCE_ROLE_ID, ABSENCE_LOG_CHANNEL_ID, STAFF_TEAM_ROLE_ID, AbsenceService,
  AbsenceError, parseAbsenceDuration, buildAbsenceEmbed } from '../src/services/absenceService.js';

function fixture() {
  const id = '123456789012345678', other = '223456789012345678';
  const staffId = STAFF_TEAM_ROLE_ID, roleId = ABSENCE_ROLE_ID, unrelated = '323456789012345678';
  let time = 1800000000000, failLog = false, failRole = false, failDb = false;
  const db = new Map(), logs = [], changes = [], deleted = [];
  const role = { id: roleId, managed: false, editable: true, permissions: { bitfield: 0n } };
  const guild = { id: 'test', ownerId: 'owner', available: true,
    client: { db: {
      async getDurable(k) { return db.has(k) ? structuredClone(db.get(k)) : null; },
      async set(k, value) { if (failDb) throw Error('db down'); db.set(k, structuredClone(value)); return true; },
    } },
    roles: { cache: new Map([[roleId, role]]), async fetch(id) { return this.cache.get(id) || null; } },
    members: { cache: new Map(), async fetch({ user }) { return this.cache.get(user) || null; },
      me: { permissions: { has: p => p === 'ManageRoles' } } },
    channels: { cache: new Map(), async fetch(id) { return this.cache.get(id) || null; } },
  };
  function makeMember(id, staff) {
    const cache = new Map([[unrelated, {}]]);
    if (staff) cache.set(staffId, {});
    const member = { id, guild, permissions: { has: p => p === 0n },
      roles: { cache,
        async add(id) { if (failRole) throw Error('roles down'); changes.push(['add', id]); cache.set(id, role); },
        async remove(id) { if (failRole) throw Error('roles down'); changes.push(['remove', id]); cache.delete(id); },
      } };
    guild.members.cache.set(id, member); return member;
  }
  const staff = makeMember(id, true), ordinary = makeMember(other, false);
  guild.channels.cache.set(ABSENCE_LOG_CHANNEL_ID, { guildId: guild.id, isTextBased: () => true,
    async send(payload) { if (failLog) throw Error('log channel down'); logs.push(payload); return { id: 'message-' + logs.length }; },
    messages: { async delete(id) { deleted.push(id); } } });
  const service = () => new AbsenceService({ logger: { error() {} }, now: () => time });
  return { id, other, guild, staff, ordinary, role, unrelated, db, logs, changes, deleted, service,
    advance: ms => { time += ms; }, now: () => time, failLog: val => { failLog = val; },
    failRole: val => { failRole = val; }, failDb: val => { failDb = val; } };
}

test('absence durations: bare days, time suffixes, word units and invalid values', () => {
  assert.equal(parseAbsenceDuration('3'), 3 * 86400000);
  assert.equal(parseAbsenceDuration('7d'), 7 * 86400000);
  assert.equal(parseAbsenceDuration('2 hours'), 7200000);
  assert.equal(parseAbsenceDuration('1 week'), 604800000);
  assert.equal(parseAbsenceDuration('1.5h'), 5400000);
  for (const value of ['0', '-1d', '366d', 'junk', '1ms', 'Infinity']) assert.throws(() => parseAbsenceDuration(value), AbsenceError);
});

test('only staff self absence adds the exact role and logs staff, duration and expiration', async () => {
  const m = fixture(), s = m.service();
  await assert.rejects(s.change(m.guild, m.other, 'set', '1', 86400000), AbsenceError);
  const result = await s.change(m.guild, m.id, 'set', '2', 86400000);
  assert.equal(result.event.expiresAt, m.now() + 86400000);
  assert.equal(result.event.type, 'set');
  assert.deepEqual(m.changes, [['add', ABSENCE_ROLE_ID]]);
  assert.ok(m.staff.roles.cache.has(ABSENCE_ROLE_ID));
  assert.ok(!m.ordinary.roles.cache.has(ABSENCE_ROLE_ID));
  const fields = m.logs[0].embeds[0].fields;
  assert.ok(fields.some(f => f.name === 'Staff Member' && f.value.includes(m.id)));
  assert.ok(fields.some(f => f.name === 'Expires At' && f.value.includes('<t:')));
  assert.ok(fields.some(f => f.name === 'Duration' && f.value === '1d'));
  assert.deepEqual(m.logs[0].allowedMentions, { parse: [] });
});

test('expiry removes only the absence role after restart and sends exactly one expiration log', async () => {
  const m = fixture(), s = m.service();
  await s.change(m.guild, m.id, 'set', '1', 1000);
  const restarted = m.service();
  m.advance(999); await restarted.reconcile(m.guild);
  assert.ok(m.staff.roles.cache.has(ABSENCE_ROLE_ID));
  m.advance(1); await restarted.reconcile(m.guild); await restarted.reconcile(m.guild);
  assert.ok(!m.staff.roles.cache.has(ABSENCE_ROLE_ID));
  assert.ok(m.staff.roles.cache.has(m.unrelated));
  assert.equal(Object.keys((await restarted.read(m.guild)).active).length, 0);
  assert.equal(m.logs.length, 2);
  assert.match(m.logs[1].embeds[0].title, /Expired/);
});

test('early removal cancels expiry, logs the previous date, and can clear a manually assigned role', async () => {
  const m = fixture(), s = m.service();
  await s.change(m.guild, m.id, 'set', '1', 1000);
  await s.change(m.guild, m.id, 'remove', '2');
  m.advance(1000); await m.service().reconcile(m.guild);
  assert.equal(m.logs.length, 2);
  assert.ok(m.logs[1].embeds[0].fields.some(f => f.name === 'Previous Expiry'));
  assert.equal(m.changes.length, 2);
  await assert.rejects(s.change(m.guild, m.id, 'remove', '3'), AbsenceError);
  m.ordinary.roles.cache.set(ABSENCE_ROLE_ID, m.role);
  await s.change(m.guild, m.other, 'remove', '4');
  assert.ok(!m.ordinary.roles.cache.has(ABSENCE_ROLE_ID));
});

test('setting another duration replaces the previous timer without adding the role twice', async () => {
  const m = fixture(), s = m.service();
  await s.change(m.guild, m.id, 'set', '1', 1000);
  m.advance(500);
  const updated = await s.change(m.guild, m.id, 'set', '2', 3000);
  assert.equal(updated.event.type, 'update');
  assert.equal(updated.event.expiresAt, m.now() + 3000);
  assert.equal(m.changes.length, 1);
  m.advance(500); await s.reconcile(m.guild);
  assert.ok(m.staff.roles.cache.has(ABSENCE_ROLE_ID));
  m.advance(2500); await s.reconcile(m.guild);
  assert.ok(!m.staff.roles.cache.has(ABSENCE_ROLE_ID));
  assert.equal(m.logs.length, 3);
});

test('write failure prevents unsaved role change; interrupted role and log operations recover', async () => {
  const m = fixture(), s = m.service();
  m.failDb(true); await assert.rejects(s.change(m.guild, m.id, 'set', '1', 5000));
  assert.equal(m.changes.length, 0);
  m.failDb(false); m.failRole(true);
  assert.equal((await s.change(m.guild, m.id, 'set', '2', 5000)).pending, true);
  m.failRole(false); m.failLog(true);
  const restarted = m.service(); await restarted.reconcile(m.guild);
  assert.ok(m.staff.roles.cache.has(ABSENCE_ROLE_ID));
  assert.equal(m.logs.length, 0);
  m.failLog(false); await restarted.reconcile(m.guild); await restarted.reconcile(m.guild);
  assert.equal(m.logs.length, 1);
});

test('pending grant is not applied after expiry or when staff membership revoked', async () => {
  const m = fixture(), s = m.service();
  m.failRole(true); await s.change(m.guild, m.id, 'set', '1', 1000);
  m.advance(1001); m.failRole(false); await s.reconcile(m.guild);
  assert.equal(m.changes.length, 0);
  assert.match(m.logs[0].embeds[0].title, /Expired/);
  m.failRole(true); await s.change(m.guild, m.id, 'set', '2', 1000);
  m.staff.roles.cache.delete(STAFF_TEAM_ROLE_ID); m.failRole(false);
  await s.reconcile(m.guild);
  assert.equal(m.changes.length, 0);
  assert.equal(Object.keys((await s.read(m.guild)).pending).length, 0);
});

test('a staff member can cancel a pending grant without it being reapplied', async () => {
  const m = fixture(), s = m.service();
  m.failRole(true); await s.change(m.guild, m.id, 'set', '1', 5000);
  await s.change(m.guild, m.id, 'remove', '2');
  m.failRole(false); await s.reconcile(m.guild);
  assert.equal(m.changes.length, 0);
  assert.equal(Object.keys((await s.read(m.guild)).pending).length, 0);
  assert.equal(m.logs.length, 1);
});

test('unmanageable or permission-granting absence role is rejected before a mutation', async () => {
  const m = fixture(), s = m.service();
  m.role.editable = false;
  await assert.rejects(s.change(m.guild, m.id, 'set', '1', 5000), AbsenceError);
  m.role.editable = true; m.role.permissions.bitfield = 8n;
  await assert.rejects(s.change(m.guild, m.id, 'set', '2', 5000), AbsenceError);
  assert.equal(m.changes.length, 0);
});

test('expiration failure is retried and only successful clearing is logged', async () => {
  const m = fixture(), s = m.service();
  await s.change(m.guild, m.id, 'set', '1', 1000);
  m.advance(1001); m.failRole(true); await s.reconcile(m.guild);
  assert.ok(m.staff.roles.cache.has(ABSENCE_ROLE_ID));
  assert.equal(m.logs.length, 1);
  m.failRole(false); await m.service().reconcile(m.guild);
  assert.ok(!m.staff.roles.cache.has(ABSENCE_ROLE_ID));
  assert.equal(m.logs.length, 2);
});


test('request waits for administrator approval and starts an exact duration from approval', async () => {
  const m = fixture(), s = m.service();
  await assert.rejects(s.request(m.guild, m.other, 'bad', 1000, 'Travel'), AbsenceError);
  await assert.rejects(s.request(m.guild, m.id, 'bad', 1000, ' '), AbsenceError);
  assert.deepEqual(await s.request(m.guild, m.id, 'req', 5000, 'Travel'), { queued: false });
  assert.equal(m.changes.length, 0);
  assert.equal(m.logs[0].content, '<@1379011455906484284>');
  assert.deepEqual(m.logs[0].allowedMentions, { parse: [], users: ['1379011455906484284'] });
  assert.match(m.logs[0].embeds[0].title, /Request/);
  assert.ok(m.logs[0].embeds[0].fields.some(f => f.name === 'Reason' && f.value === 'Travel'));
  await assert.rejects(s.request(m.guild, m.id, 'duplicate', 5000, 'Travel'), AbsenceError);
  await assert.rejects(s.review(m.guild, m.id, 'req', 'message-1', 'accept'), AbsenceError);
  m.ordinary.permissions.has = p => p === 'Administrator' || p === 0n;
  const restarted = m.service();
  m.advance(60000);
  await assert.rejects(restarted.review(m.guild, m.other, 'req', 'wrong-message', 'accept'), AbsenceError);
  const result = await restarted.review(m.guild, m.other, 'req', 'message-1', 'accept');
  assert.equal(result.event.expiresAt, m.now() + 5000);
  assert.equal(result.event.approvedBy, m.other);
  assert.deepEqual(m.changes, [['add', ABSENCE_ROLE_ID]]);
  assert.deepEqual(m.deleted, ['message-1']);
  assert.match(m.logs[1].embeds[0].title, /Absence Accepted/);
  assert.ok(m.logs[1].embeds[0].fields.some(f => f.name === 'Reason' && f.value === 'Travel'));
  await assert.rejects(restarted.review(m.guild, m.other, 'req', 'message-1', 'accept'), AbsenceError);
  m.advance(5000);
  await m.service().reconcile(m.guild);
  assert.deepEqual(m.changes, [['add', ABSENCE_ROLE_ID], ['remove', ABSENCE_ROLE_ID]]);
  assert.match(m.logs[2].embeds[0].title, /Expired/);
});

test('denial and requester cancellation remove the request without granting the role', async () => {
  const m = fixture(), s = m.service();
  m.ordinary.permissions.has = p => p === 'Administrator';
  await s.request(m.guild, m.id, 'r1', 1000, 'Travel');
  await s.review(m.guild, m.other, 'r1', 'message-1', 'deny');
  assert.deepEqual(m.deleted, ['message-1']);
  assert.match(m.logs[1].embeds[0].title, /Denied/);
  await s.request(m.guild, m.id, 'r2', 1000, 'Travel');
  assert.equal((await s.change(m.guild, m.id, 'remove', 'x')).cancelled, true);
  assert.deepEqual(m.deleted, ['message-1', 'message-3']);
  assert.deepEqual(m.changes, []);
});

test('request and approved role delivery recover after restart', async () => {
  const m = fixture(), s = m.service();
  m.ordinary.permissions.has = p => p === 'Administrator';
  m.failLog(true);
  assert.equal((await s.request(m.guild, m.id, 'req', 5000, 'Travel')).queued, true);
  m.failLog(false);
  const restarted = m.service();
  await restarted.reconcile(m.guild);
  assert.equal(m.logs.length, 1);
  m.failRole(true);
  assert.equal((await restarted.review(m.guild, m.other, 'req', 'message-1', 'accept')).pending, true);
  assert.equal(m.deleted.length, 0);
  m.failRole(false);
  m.failLog(true);
  await m.service().reconcile(m.guild);
  assert.ok(m.staff.roles.cache.has(ABSENCE_ROLE_ID));
  assert.equal(m.deleted.length, 0);
  m.failLog(false);
  await m.service().reconcile(m.guild);
  assert.match(m.logs[1].embeds[0].title, /Absence Accepted/);
  assert.deepEqual(m.deleted, ['message-1']);
});

test('listed absence ranks may request without Manage Server, never self-approve', async () => {
  for (const id of ['1584402962455724052', '1584406989474365500', '1536865838257410119']) {
    const m = fixture(), s = m.service();
    m.ordinary.roles.cache.set(id, {});
    await s.request(m.guild, m.other, '42', 3600000, 'away');
    assert.equal(m.ordinary.roles.cache.has(ABSENCE_ROLE_ID), false);
    assert.equal(m.logs.length, 1);
    await assert.rejects(s.review(m.guild, m.other, '42', 'message', 'accept'), /administrators/);
  }
});
