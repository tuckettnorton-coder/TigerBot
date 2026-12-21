import test from 'node:test';
import assert from 'node:assert/strict';
import { TICKET_TYPES } from '../src/config/ticketTypes.js';

const staff = '1513634231480483991';
const regear = '1566201577403064360';
const oldStaff = '1505252058591138004';
const oldSupport = '1536860897509900389';
const expectedAccess = {
  buying_selling_spawners: [oldStaff, 'Buyer/Seller'],
  claim_giveaway: [oldStaff, oldSupport],
  support: [oldStaff, oldSupport],
  shulker_service: [oldStaff, oldSupport],
  middleman: [oldStaff, 'Buyer/Seller'],
  advertisement: [oldStaff, oldSupport, 'Mod'],
  sponsor_giveaway: [oldStaff],
};

for (const [id, accessRoles] of Object.entries(expectedAccess)) {
  test(`${id}: pings only the new role (plus Regear role for Regear) and keeps existing staff access`, () => {
    const ticket = TICKET_TYPES[id];
    const pingRoles = id === 'shulker_service' ? [staff, regear] : [staff];
    assert.deepEqual(ticket.pingRoles, pingRoles);
    assert.deepEqual(ticket.accessRoles, accessRoles);
    assert.ok(ticket.welcomeMessage.includes(`||<@&${staff}>||`));
    assert.deepEqual([...ticket.welcomeMessage.matchAll(/<@&(\d+)>/g)].map(m => m[1]), pingRoles);
    assert.equal(ticket.welcomeMessage.includes('{user}'), true);
  });
}

test('Building and Digging retain their original roles and welcome messages', () => {
  for (const id of ['building_services', 'digging_services']) {
    const ticket = TICKET_TYPES[id];
    assert.deepEqual(ticket.pingRoles, [oldStaff, '1536861272610709534', oldSupport, '1517213500655796265']);
    assert.equal(ticket.welcomeMessage, '{user} Welcome a <@&1517213500655796265> <@&1536861272610709534> will get to you shortly.');
  }
});

test('Staff reports and bot-only tickets retain their specialized notifications', () => {
  assert.deepEqual(TICKET_TYPES.report_staff.pingRoles, ['Admin', 'Head | Manager']);
  for (const id of ['bot_support', 'custom_bot']) {
    assert.deepEqual(TICKET_TYPES[id].supportUsers, ['1379011455906484284']);
    assert.ok(!TICKET_TYPES[id].pingRoles?.includes(staff));
  }
});
