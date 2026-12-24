import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import {
  STAFF_NICKNAME_RANKS, getStaffNicknameRank, hasHigherStaffRole,
  buildStaffNickname, registerStaffNicknameSync,
} from '../src/events/staffNicknameSync.js';

const mediaId = '1585461267785846784';
const modId = '1529312315504197822';
const role = (id, position) => ({ id, position, comparePositionTo(other) { return position - other.position; } });
const media = role(mediaId, 20);
const mod = role(modId, 30);
const higher = role('higher', 40);
const everyone = role('everyone', 0);

function fixture(assigned = [media]) {
  const guild = {
    id: 'guild', available: true,
    roles: { cache: new Map([media, mod, higher, everyone].map(r => [r.id, r])) },
    members: {
      cache: new Map(),
      me: { permissions: { has: p => p === 'ManageNicknames' } },
      async fetch() { return this.cache; },
    },
  };
  const client = new EventEmitter();
  client.guilds = { cache: new Map([[guild.id, guild]]) };
  const calls = [];
  function member(roles, nickname = null) {
    const assignedRoles = [...roles, everyone];
    return {
      id: 'person', guild, user: { displayName: 'TigerFX_', bot: false }, manageable: true, nickname,
      roles: { cache: new Map(assignedRoles.map(r => [r.id, r])),
        highest: assignedRoles.reduce((a, b) => a.comparePositionTo(b) > 0 ? a : b) },
      async setNickname(next) { calls.push(next); this.nickname = next; },
    };
  }
  const initial = member(assigned);
  guild.members.cache.set(initial.id, initial);
  return { guild, client, member, initial, calls };
}

test('Media Mod is a managed rank and uses the existing nickname format', () => {
  assert.equal(STAFF_NICKNAME_RANKS.find(([id]) => id === mediaId)[1], 'Media Mod');
  const f = fixture();
  assert.equal(getStaffNicknameRank(f.initial), 'Media Mod');
  assert.equal(buildStaffNickname('Media Mod', 'TigerFX_'), 'Media Mod | TigerFX_');
  assert.equal(buildStaffNickname('Media Mod', 'a'.repeat(100)).length, 32);
});

test('Media Mod respects the same Discord hierarchy and higher-role exemptions', () => {
  const f = fixture();
  assert.equal(getStaffNicknameRank(f.member([media, mod])), 'Mod');
  assert.equal(hasHigherStaffRole(f.member([media, higher])), true);
  assert.equal(hasHigherStaffRole(f.member([media, mod])), false);
});

test('startup, role removal and role re-addition sync Media Mod nicknames', async () => {
  const f = fixture();
  await registerStaffNicknameSync(f.client, { info() {}, warn() {} });
  assert.deepEqual(f.calls, ['Media Mod | TigerFX_']);
  const removed = f.member([], f.initial.nickname);
  f.guild.members.cache.set(removed.id, removed);
  f.client.emit('guildMemberUpdate', f.initial, removed);
  await setImmediate();
  assert.deepEqual(f.calls, ['Media Mod | TigerFX_', null]);
  const restored = f.member([media], removed.nickname);
  f.guild.members.cache.set(restored.id, restored);
  f.client.emit('guildMemberUpdate', removed, restored);
  await setImmediate();
  assert.deepEqual(f.calls, ['Media Mod | TigerFX_', null, 'Media Mod | TigerFX_']);
});
