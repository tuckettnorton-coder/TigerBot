import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, Collection, OverwriteType, PermissionFlagsBits, PermissionsBitField, TextInputStyle } from 'discord.js';
import { STAFF_TICKET_RANKS, MEDIA_MOD_TICKET_STAFF_ROLE_ID, TICKET_TYPES } from '../src/config/ticketTypes.js';
import { createTicketChannel, getTicketFromChannel, isStaffForTicket, MAX_OPEN_TICKETS_PER_TYPE, requestClose, resolveTicketAccessRoles } from '../src/services/ticketService.js';
import { canRenameTicket } from '../src/commands/Tickets/rename.js';
import { addTicketUser } from '../src/services/ticketParticipantService.js';
import ticketSelect from '../src/interactions/selectMenus/ticket_select.js';
import ticketPanel from '../src/commands/Tickets/panel.js';
import { db } from '../src/utils/database.js';

const typeId = 'clip_farm_request';
const categoryId = '1585473967114948648';
const media = '1585461267785846784';
const staff = '1513634231480483991';
const owner = { id: '123456789012345678', username: 'ClipPlayer', tag: 'ClipPlayer' };
const answers = { idea: 'A clip farm idea', ign: 'ClipPlayer' };
const ticket = TICKET_TYPES[typeId];

function fixture() {
  const roles = new Collection([
    [media, { id: media, name: 'Media Mod' }],
    ...STAFF_TICKET_RANKS.map(id => [id, { id, name: id }]),
    [staff, { id: staff, name: 'Staff Team' }],
  ]);
  const categories = new Collection();
  for (const definition of Object.values(TICKET_TYPES)) {
    const id = definition.categoryId || definition.categoryName;
    categories.set(id, { id, name: definition.categoryName, type: ChannelType.GuildCategory });
  }
  const channels = new Collection(categories);
  const created = [], sent = [], edits = [];
  const bot = { id: '333333333333333333' };
  const guild = {
    id: '444444444444444444',
    roles: { cache: roles, everyone: { id: '444444444444444444' } },
    members: { me: bot, cache: new Collection([[owner.id, owner]]) },
    channels: {
      cache: channels,
      async fetch(id) { return id ? channels.get(id) || null : channels; },
      async create(options) {
        created.push(options);
        const id = String(555555555555555550n + BigInt(created.length));
        const cache = new Collection(options.permissionOverwrites.map(overwrite => [
          overwrite.id, {
            ...overwrite, allow: new PermissionsBitField(overwrite.allow || []),
            deny: new PermissionsBitField(overwrite.deny || []),
          },
        ]));
        const channel = {
          ...options, id, guild, parentId: options.parent, parent: categories.get(options.parent),
          client: { user: bot },
          permissionsFor: () => new PermissionsBitField(0n),
          permissionOverwrites: { cache, async edit(...args) { edits.push(args); } },
          async send(payload) { sent.push(payload); return { id: '666666666666666666', async edit(update) { Object.assign(payload, update); } }; },
          messages: { async fetch() { return new Collection(); } },
        };
        channels.set(id, channel);
        return channel;
      },
    },
  };
  function member(roleId) {
    return { id: '777777777777777777', displayName: 'Example Staff', guild,
      roles: { cache: new Collection(roleId ? [[roleId, roles.get(roleId)]] : []) },
      permissions: new PermissionsBitField(0n) };
  }
  return { guild, member, channels, created, sent, edits };
}

test('the public panel uses the requested order and the two-question modal includes Clip Farm Request', async () => {
  const f = fixture();
  assert.equal(MEDIA_MOD_TICKET_STAFF_ROLE_ID, media);
  assert.equal(ticket.categoryId, categoryId);
  assert.equal(ticket.label, 'Clip Farm Request');
  assert.deepEqual(ticket.pingRoles, [media]);
  assert.deepEqual(ticket.accessRoles, STAFF_TICKET_RANKS);
  assert.deepEqual(ticket.form.map(({ id, label, required }) => ({ id, label, required })), [
    { id: 'idea', label: "What's your idea?", required: true },
    { id: 'ign', label: "What's your IGN?", required: true },
  ]);

  let panel, modal;
  await ticketPanel.execute({
    guild: f.guild, memberPermissions: new PermissionsBitField(PermissionFlagsBits.ManageGuild),
    options: { getSubcommand: () => 'post', getSubcommandGroup: () => null },
    channel: { async send(payload) { panel = payload; } },
    async deferReply() {}, async editReply() {},
  });
  const options = panel.components[0].toJSON().components.find(component => component.type === 1).components[0].options;
  assert.deepEqual(options.map(option => option.value), [
    'support',
    'buying_selling_spawners',
    'digging_services',
    'building_services',
    'shulker_service',
    'claim_giveaway',
    'sponsor_giveaway',
    'clip_farm_request',
    'report_staff',
    'middleman',
    'advertisement',
  ]);
  assert.equal(options.length, Object.values(TICKET_TYPES).filter(definition => !definition.botOnly).length);
  const option = options.find(option => option.value === typeId);
  assert.equal(option.label, ticket.label);
  await ticketSelect.execute({
    guild: f.guild, user: owner, values: [typeId], customId: 'ticket_select',
    async showModal(builder) { modal = builder.toJSON(); },
  });
  assert.equal(modal.custom_id, 'ticket_form:' + typeId);
  assert.deepEqual(modal.components.map(row => row.components[0].custom_id), ['idea', 'ign']);
  assert.equal(modal.components[0].components[0].style, TextInputStyle.Paragraph);
  assert.ok(modal.components.every(row => row.components[0].required));
});

test('Clip Farm uses the exact configured category, private grants, and one spoilered role ping', async t => {
  const f = fixture();
  const stored = new Map();
  t.mock.method(db, 'initialize', async () => {});
  t.mock.method(db, 'set', async (key, value) => { stored.set(key, value); return true; });
  t.mock.method(db, 'get', async key => stored.get(key) || null);
  t.mock.method(db, 'getDurable', async key => stored.get(key) || null);
  const result = await createTicketChannel({ guild: f.guild, user: owner, typeId, answers });
  assert.equal(result.metadata.typeId, typeId);
  assert.equal(f.created[0].parent, categoryId);
  assert.match(f.created[0].name, /^clip-farm-\d{4}$/);
  assert.equal(getTicketFromChannel(result.channel).typeId, typeId);
  const grants = result.channel.permissionOverwrites.cache;
  assert.equal(grants.get(f.guild.id).type, OverwriteType.Role);
  assert.ok(grants.get(f.guild.id).deny.has(PermissionFlagsBits.ViewChannel));
  assert.ok(grants.get(owner.id).allow.has(PermissionFlagsBits.ViewChannel));
  assert.ok(grants.get(media).allow.has(PermissionFlagsBits.UseApplicationCommands));
  assert.ok(!grants.has(staff));
  for (const id of STAFF_TICKET_RANKS) assert.equal(grants.get(media).allow.bitfield, grants.get(id).allow.bitfield);
  assert.deepEqual(f.sent[0].allowedMentions.roles, [media]);
  assert.deepEqual(f.sent[0].allowedMentions.users, [owner.id]);
  assert.match(f.sent[0].content, /\|\|<@&1585461267785846784>\|\|/);
  assert.ok(!f.sent[0].content.includes(staff));
  assert.equal(f.sent[1].embeds[0].title, ticket.label);
  assert.deepEqual(f.sent[1].embeds[0].fields.slice(1).map(({ name, value }) => ({ name, value })), [
    { name: 'Clip Farm Idea', value: answers.idea },
    { name: 'IGN', value: answers.ign },
  ]);

  const mediaMember = f.member(media);
  await requestClose(result.channel, mediaMember);
  assert.deepEqual(f.sent.at(-1).allowedMentions.users, [owner.id]);
  assert.equal(f.sent.at(-1).embeds[0].toJSON().title, 'Close Request');
  assert.equal((await addTicketUser(result.channel, mediaMember, { id: '888888888888888888', bot: false })).alreadyAdded, false);
  assert.equal(f.edits.length, 1);
});

test('Media Mod has Staff Team controls only in Clip Farm Request tickets', () => {
  const f = fixture();
  const member = f.member(media);
  const channel = { permissionsFor: () => new PermissionsBitField(0n) };
  assert.deepEqual(resolveTicketAccessRoles(f.guild, ticket).map(role => role.id), [media, ...STAFF_TICKET_RANKS]);
  for (const role of [media, ...STAFF_TICKET_RANKS]) {
    assert.equal(isStaffForTicket(f.member(role), ticket), true);
    assert.equal(canRenameTicket(f.member(role), channel, { typeId }), true);
  }
  assert.equal(isStaffForTicket(f.member(null), ticket), false);
  assert.equal(canRenameTicket(f.member(null), channel, { typeId }), false);
  for (const [otherId, definition] of Object.entries(TICKET_TYPES)) {
    if (otherId === typeId) continue;
    assert.equal(isStaffForTicket(member, definition), false, otherId);
    assert.equal(canRenameTicket(member, channel, { typeId: otherId }), false, otherId);
  }
});

test('Clip Farm requires both complete answers and retains the three-ticket limit', async () => {
  const f = fixture();
  for (const invalid of [{ idea: '', ign: 'Name' }, { idea: 'Idea', ign: '   ' }, { idea: 'a'.repeat(1025), ign: 'Name' }]) {
    await assert.rejects(createTicketChannel({ guild: f.guild, user: owner, typeId, answers: invalid }), /Please answer/);
  }
  for (let i = 0; i < MAX_OPEN_TICKETS_PER_TYPE; i++) {
    f.channels.set(String(i), { id: String(i), type: ChannelType.GuildText, topic: 'Ticket owner: ' + owner.id + ' | Ticket service: ' + typeId });
  }
  const result = await createTicketChannel({ guild: f.guild, user: owner, typeId, answers });
  assert.ok(result.existing);
  assert.match(result.limitMessage, /3 open tickets/);
  assert.equal(f.created.length, 0);
});

test('regular claims keep the opening panel, reserve newest wins first and reject concurrent duplicates', async () => {
  const { guild, sent } = fixture();
  const draw = { guildId: guild.id, hostId: staff, winnerIds: [owner.id], channelId: media,
    ended: true, endedAt: '2026-12-23T10:00:00Z', regularClaimsTracked: true };
  let data = [
    { ...draw, messageId: '100', prize: '50m' },
    { ...draw, messageId: '101', prize: '200m', rerolledAt: '2026-12-23T12:00:00Z' },
    { ...draw, messageId: '102', prize: 'Daily', autoGiveawayId: 'daily', endedAt: '2026-12-24T12:00:00Z' },
  ];
  guild.client = { db: { get: () => structuredClone(data), set(key, value) { data = structuredClone(value); return true; } } };
  const submit = () => createTicketChannel({ guild, user: owner, typeId: 'claim_giveaway',
    submittedAt: Date.parse('2026-12-23T13:00:00Z'),
    answers: { hosted_by: 'fake', win_amount: '999m', ign: 'TigerFX_', win_ss: 'yes' } });
  const [first, second] = await Promise.all([submit(), submit(), submit()]);
  const openings = sent.filter(m => m.components);
  assert.equal(openings.length, 3);
  const [latest, older, denied] = openings.map(m => m.embeds[1].toJSON());
  assert.equal(latest.color, 0x23a55a);
  assert.match(latest.description, /\/101\)/);
  assert.equal(latest.fields[0].value, '200m');
  assert.equal(latest.fields[1].value, '<@' + staff + '>');
  assert.equal(latest.fields[2].value, '`TigerFX_`');
  assert.match(latest.fields[3].value, new RegExp(String(Date.parse(data[1].rerolledAt) / 1000)));
  assert.equal(older.fields[0].value, '50m');
  assert.equal(denied.color, 0xed4245);
  assert.match(denied.description, /already claimed/);
  assert.equal(data[1].regularClaims[owner.id].ticketId, first.channel.id);
  assert.equal(data[0].regularClaims[owner.id].ticketId, second.channel.id);
  assert.equal(data[2].regularClaims, undefined);
});

test('automatic claim tickets bypass regular giveaway checks', async () => {
  const { guild, sent } = fixture();
  await createTicketChannel({ guild, user: owner, typeId: 'claim_giveaway', autoClaim: true,
    answers: { hosted_by: 'Daily', win_amount: '1m', ign: 'Player', win_ss: 'yes' } });
  assert.equal(sent.find(m => m.components).embeds.length, 1);
});
