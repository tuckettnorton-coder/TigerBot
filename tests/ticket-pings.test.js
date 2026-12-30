import test from 'node:test';
import assert from 'node:assert/strict';
import { STAFF_TICKET_RANKS, BUILDER_TICKET_RANKS, MARKET_TICKET_STAFF_ROLE_IDS, TICKET_TYPES } from '../src/config/ticketTypes.js';

const staff = '1513634231480483991';
const regear = '1566201577403064360';
const expectedAccess = {
  buying_selling_spawners: [...MARKET_TICKET_STAFF_ROLE_IDS, 'Buyer/Seller'],
  claim_giveaway: STAFF_TICKET_RANKS,
  support: STAFF_TICKET_RANKS,
  shulker_service: STAFF_TICKET_RANKS,
  middleman: MARKET_TICKET_STAFF_ROLE_IDS,
  advertisement: [...STAFF_TICKET_RANKS, 'Mod'],
  sponsor_giveaway: STAFF_TICKET_RANKS,
};

for (const [id, accessRoles] of Object.entries(expectedAccess)) {
  test(`${id}: pings only the new role (plus Regear role for Regear) and keeps existing staff access`, () => {
    const ticket = TICKET_TYPES[id];
    const pingRoles = id === 'shulker_service' ? [staff, regear] : [staff];
    assert.deepEqual(ticket.pingRoles, pingRoles);
    assert.ok(ticket.pingOnlyRoles.includes(staff));
    assert.deepEqual(ticket.accessRoles, accessRoles);
    assert.ok(ticket.welcomeMessage.includes(`||<@&${staff}>||`));
    assert.deepEqual([...ticket.welcomeMessage.matchAll(/<@&(\d+)>/g)].map(m => m[1]), pingRoles);
    assert.equal(ticket.welcomeMessage.includes('{user}'), true);
  });
}

test('Building and Digging ping only the Builder/Digger role and retain staff access', () => {
  const builder = '1584402962455724052';
  for (const id of ['building_services', 'digging_services']) {
    const ticket = TICKET_TYPES[id];
    assert.deepEqual(ticket.pingRoles, [builder]);
    assert.deepEqual(ticket.accessRoles, [...STAFF_TICKET_RANKS, ...BUILDER_TICKET_RANKS]);
    assert.equal(ticket.welcomeMessage, `{user} Welcome a ||<@&${builder}>|| will get to you shortly.`);
  }
});

test('Staff reports and bot-only tickets retain their specialized notifications', () => {
  assert.deepEqual(TICKET_TYPES.report_staff.pingRoles, ['Admin', 'Head | Manager', staff]);
  for (const id of ['bot_support', 'custom_bot']) {
    assert.deepEqual(TICKET_TYPES[id].supportUsers, ['1379011455906484284']);
    assert.ok(!TICKET_TYPES[id].pingRoles?.includes(staff));
  }
});
