import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { TICKET_TYPES, BUILDER_TICKET_STAFF_ROLE_ID } from '../src/config/ticketTypes.js';
import { isStaffForTicket, getTicketFromChannel } from '../src/services/ticketService.js';
import { canRenameTicket } from '../src/commands/Tickets/rename.js';
import { addTicketUser } from '../src/services/ticketParticipantService.js';

const staff = '1513634231480483991';
const builder = '1584402962455724052';
const owner = '123456789012345678';
const roles = [staff, builder].map(id => ({ id, name: id }));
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
    assert.equal(canRenameTicket(makeMember(staff), channel, getTicketFromChannel(channel)), true, typeId);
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
