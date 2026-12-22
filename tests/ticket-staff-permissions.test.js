import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { TICKET_TYPES, BUILDER_TICKET_STAFF_ROLE_ID } from '../src/config/ticketTypes.js';
import { isStaffForTicket, getTicketFromChannel, resolveTicketAccessRoles, reconcileSpawnerTicketPermissions } from '../src/services/ticketService.js';
import { canRenameTicket } from '../src/commands/Tickets/rename.js';
import { addTicketUser } from '../src/services/ticketParticipantService.js';

const staff = '1513634231480483991';
const builder = '1584402962455724052';
const owner = '123456789012345678';
const buyer = '234567890123456780';
const oldStaff = '1505252058591138004';
const roles = [staff, builder, oldStaff].map(id => ({ id, name: id }));
roles.push({ id: buyer, name: 'Buyer/Seller' });
function makeMember(roleId, permissions = []) {
  const cache = new Map(roles.map(role => [role.id, role]));
  cache.find = predicate => roles.find(predicate);
  return {
    id: '234567890123456789',
    guild: { roles: { cache } },
    roles: { cache: new Map(roleId ? [[roleId, cache.get(roleId)]] : []) },
    permissions: { has: permission => permissions.includes(permission) },
  };
}

function makeChannel(typeId, canManage = false) {
  const edits = [];
  const openerOverwrite = { id: owner, type: 1, allow: { has: () => true } };
  const channel = {
    type: ChannelType.GuildText,
    name: 'renamed-1234',
    topic: `Ticket owner: ${owner} | This is the start of the #building-1234 private channel. | Ticket service: ${typeId}`,
    parent: { name: TICKET_TYPES[typeId].categoryName },
    guild: { members: { cache: new Map([[owner, {}]]) } },
    permissionsFor: () => ({ has: permission => canManage && permission === PermissionFlagsBits.ManageChannels }),
    permissionOverwrites: { cache: { find: fn => fn(openerOverwrite) ? openerOverwrite : undefined, get: () => undefined }, edit: async (...args) => edits.push(args) },
  };
  return { channel, edits };
}

test('Builder/Digger role matches Staff Team ticket controls and rename access in both services', () => {
  assert.equal(BUILDER_TICKET_STAFF_ROLE_ID, builder);
  for (const typeId of ['building_services', 'digging_services']) {
    const { channel } = makeChannel(typeId);
    const ticket = getTicketFromChannel(channel);
    assert.equal(ticket.typeId, typeId);
    for (const role of [staff, builder]) {
      const member = makeMember(role);
      assert.equal(isStaffForTicket(member, TICKET_TYPES[typeId]), true);
      assert.equal(canRenameTicket(member, channel, ticket), true);
    }
    assert.ok(TICKET_TYPES[typeId].pingRoles.includes(builder));
  }
});

test('Builder/Digger role alone cannot manage or rename unrelated tickets', () => {
  for (const typeId of Object.keys(TICKET_TYPES).filter(id => !['building_services', 'digging_services'].includes(id))) {
    const { channel } = makeChannel(typeId);
    const member = makeMember(builder);
    assert.equal(isStaffForTicket(member, TICKET_TYPES[typeId]), false, typeId);
    assert.equal(canRenameTicket(member, channel, getTicketFromChannel(channel)), false, typeId);
    assert.equal(canRenameTicket(makeMember(staff), channel, getTicketFromChannel(channel)), typeId !== 'buying_selling_spawners', typeId);
  }
});

test('Rename still accepts administrators and Manage Channels permissions', () => {
  const { channel } = makeChannel('support', true);
  const ticket = getTicketFromChannel(channel);
  assert.equal(canRenameTicket(makeMember(null), channel, ticket), true);
  const restricted = makeChannel('support').channel;
  assert.equal(canRenameTicket(makeMember(null, [PermissionFlagsBits.Administrator]), restricted, ticket), true);
  assert.equal(canRenameTicket(makeMember(null), restricted, ticket), false);
  assert.equal(canRenameTicket(makeMember(builder), channel, null), false);
});

test('Builder/Digger can add a participant only in Building or Digging tickets', async () => {
  const member = makeMember(builder);
  const user = { id: '345678901234567890', bot: false };
  for (const typeId of ['building_services', 'digging_services']) {
    const { channel, edits } = makeChannel(typeId);
    assert.equal((await addTicketUser(channel, member, user)).alreadyAdded, false);
    assert.equal(edits.length, 1);
    assert.equal(edits[0][0], user.id);
    assert.equal(edits[0][1].ViewChannel, true);
  }
  const { channel, edits } = makeChannel('support');
  await assert.rejects(addTicketUser(channel, member, user), /support team role/);
  assert.equal(edits.length, 0);
});


test('Staff Team is ping-only in buying and selling spawner tickets; authorized staff retain access', async () => {
  const definition = TICKET_TYPES.buying_selling_spawners;
  const member = makeMember(staff);
  const { channel, edits } = makeChannel('buying_selling_spawners');
  assert.deepEqual(definition.pingRoles, [staff]);
  assert.ok(definition.welcomeMessage.includes('<@&' + staff + '>'));
  assert.deepEqual(resolveTicketAccessRoles(member.guild, definition).map(role => role.id), [oldStaff, buyer]);
  assert.equal(isStaffForTicket(member, definition), false);
  assert.equal(canRenameTicket(member, channel, getTicketFromChannel(channel)), false);
  await assert.rejects(addTicketUser(channel, member, { id: '345678901234567890', bot: false }), /support team role/);
  assert.equal(edits.length, 0);
  for (const role of [buyer, oldStaff]) {
    const authorized = makeMember(role);
    authorized.roles.cache.set(staff, roles[0]);
    assert.equal(isStaffForTicket(authorized, definition), true);
    assert.equal(canRenameTicket(authorized, channel, getTicketFromChannel(channel)), true);
  }
  assert.equal(isStaffForTicket(makeMember(staff, [PermissionFlagsBits.Administrator]), definition), true);
  assert.equal(isStaffForTicket(member, TICKET_TYPES.middleman), true);
});

test('startup only removes the old role overwrite from open spawner tickets', async () => {
  const removed = [];
  const spawner = makeChannel('buying_selling_spawners').channel;
  const support = makeChannel('support').channel;
  const renamed = { ...spawner, id: 'renamed', name: 'custom-ticket' };
  const denyOnly = { ...spawner, id: 'deny-only' };
  const legacy = { ...spawner, id: 'legacy', topic: '', name: 'skeleton-64-buy-1234' };
  spawner.id = 'spawner';
  support.id = 'support';
  for (const channel of [spawner, support, renamed, denyOnly, legacy]) {
    channel.permissionOverwrites = {
      cache: new Map([[staff, { type: 0, allow: { bitfield: channel === denyOnly ? 0n : 1024n } }], [buyer, { type: 0 }], [owner, { id: owner, type: 1, allow: { has: () => true } }]]),
      async delete(id) { removed.push([channel.id, id]); this.cache.delete(id); },
    };
    channel.permissionOverwrites.cache.find = predicate => [...channel.permissionOverwrites.cache.values()].find(predicate);
  }
  legacy.parentId = 'legacy-category';
  const channels = new Map([spawner, support, renamed, denyOnly, legacy].map(c => [c.id, c]));
  const guild = { roles: { cache: new Map([[staff, {}]]) }, channels: { cache: channels, async fetch() {} } };
  const client = { guilds: { cache: new Map([['guild', guild]]) } };
  assert.deepEqual(await reconcileSpawnerTicketPermissions(client), { updated: 3, errors: 0 });
  assert.deepEqual(removed, [['spawner', staff], ['renamed', staff], ['legacy', staff]]);
  assert.ok(support.permissionOverwrites.cache.has(staff));
  assert.ok(spawner.permissionOverwrites.cache.has(buyer));
  assert.ok(denyOnly.permissionOverwrites.cache.has(staff));
  assert.deepEqual(await reconcileSpawnerTicketPermissions(client), { updated: 0, errors: 0 });
});
