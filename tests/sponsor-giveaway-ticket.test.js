import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType } from 'discord.js';
import { createTicketChannel, MAX_OPEN_TICKETS_PER_TYPE } from '../src/services/ticketService.js';
import { TICKET_TYPES } from '../src/config/ticketTypes.js';

const user = { id: '123456789012345678' };

function mockGuild(typeId = 'sponsor_giveaway') {
  let fetches = 0;
  const channels = new Map(Array.from({ length: MAX_OPEN_TICKETS_PER_TYPE }, (_, i) => {
    const id = String(i);
    return [id, {
      id,
      type: ChannelType.GuildText,
      topic: `Ticket owner: ${user.id} | Ticket service: ${typeId}`,
    }];
  }));
  return {
    id: 'test-guild',
    get fetches() { return fetches; },
    channels: {
      async fetch() { fetches++; return channels; },
      async create() { assert.fail('No channel should be created by this test'); },
    },
  };
}

test('sponsor giveaway rejects below-minimum and invalid amounts before accessing Discord channels', async () => {
  for (const amount of ['24.9M', '24999999', '24,999,999', '24999k', '0.024999999B', '0', '-25M', 'abc', '25M extra', '', undefined]) {
    const guild = mockGuild();
    await assert.rejects(createTicketChannel({
      guild, user, typeId: 'sponsor_giveaway', answers: { sponsor_amount: amount },
    }), /at least \*\*25M/, String(amount));
    assert.equal(guild.fetches, 0, String(amount));
  }
});

test('25M and higher pass sponsor validation and continue to the normal ticket limit check', async () => {
  for (const amount of ['25M', '25m', '25000000', '25,000,000', '25000K', '0.025B', '$25M', '25.000001M', '50M', '1B']) {
    const guild = mockGuild();
    const result = await createTicketChannel({
      guild, user, typeId: 'sponsor_giveaway', answers: { sponsor_amount: amount },
    });
    assert.ok(result.existing, String(amount));
    assert.equal(guild.fetches, 1, String(amount));
  }
});

test('sponsor minimum is displayed and other ticket types are unaffected', async () => {
  assert.match(TICKET_TYPES.sponsor_giveaway.description, /minimum 25M/i);
  assert.match(TICKET_TYPES.sponsor_giveaway.form[0].label, /minimum 25M/i);
  const guild = mockGuild('support');
  assert.ok((await createTicketChannel({ guild, user, typeId: 'support' })).existing);
});
