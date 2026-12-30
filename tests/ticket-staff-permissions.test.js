import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { STAFF_TICKET_RANKS, BUILDER_TICKET_RANKS, TICKET_TYPES, BUILDER_TICKET_STAFF_ROLE_ID, MARKET_TICKET_STAFF_ROLE_IDS } from '../src/config/ticketTypes.js';
import { isStaffForTicket, getTicketFromChannel, resolveTicketAccessRoles, reconcileSpawnerTicketPermissions } from '../src/services/ticketService.js';
import { canRenameTicket } from '../src/commands/Tickets/rename.js';
import { addTicketUser } from '../src/services/ticketParticipantService.js';
import { reconcileRestrictedTickets } from '../src/events/restrictedTicketPermissions.js';

const staff = '1513634231480483991';
const builder = '1584402962455724052';
const owner = '123456789012345678';
const buyer = '234567890123456780';
const oldStaff = '1505252058591138004';
const juniorHelper = '1536860897509900389';
const roles = [staff, builder, ...BUILDER_TICKET_RANKS, juniorHelper, ...MARKET_TICKET_STAFF_ROLE_IDS].map(id => ({ id, name: id }));
roles.push({ id: 'admin', name: 'Admin' }, { id: 'headManager', name: 'Head | Manager' });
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

test('Staff and builder ranks have ticket controls and rename access in both services', () => {
  assert.equal(BUILDER_TICKET_STAFF_ROLE_ID, builder);
  for (const typeId of ['building_services', 'digging_services']) {
    const { channel } = makeChannel(typeId);
    const ticket = getTicketFromChannel(channel);
    assert.equal(ticket.typeId, typeId);
    for (const role of [staff, builder]) {
      assert.equal(isStaffForTicket(makeMember(role), TICKET_TYPES[typeId]), false);
      assert.equal(canRenameTicket(makeMember(role), channel, ticket), false);
    }
    for (const role of [...STAFF_TICKET_RANKS, ...BUILDER_TICKET_RANKS]) {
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
    const member = makeMember(BUILDER_TICKET_RANKS[0]);
    assert.equal(isStaffForTicket(member, TICKET_TYPES[typeId]), false, typeId);
    assert.equal(canRenameTicket(member, channel, getTicketFromChannel(channel)), false, typeId);
    assert.equal(canRenameTicket(makeMember(staff), channel, getTicketFromChannel(channel)), false, typeId);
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
  const member = makeMember(BUILDER_TICKET_RANKS[0]);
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
  assert.deepEqual(resolveTicketAccessRoles(member.guild, definition).map(role => role.id), [...MARKET_TICKET_STAFF_ROLE_IDS, buyer]);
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
  assert.equal(isStaffForTicket(member, TICKET_TYPES.middleman), false);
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

test('the five selected staff ranks can access buying/selling and Middleman, Staff Team is ping-only in three services', async () => {
  assert.deepEqual(MARKET_TICKET_STAFF_ROLE_IDS, ['1584367528015306812','1529312315504197822','1536862034283593738','1584367906718875748','1505252058591138004']);
  for (const typeId of ['buying_selling_spawners','middleman']) {
    const definition = TICKET_TYPES[typeId];
    const { channel } = makeChannel(typeId);
    const ticket = getTicketFromChannel(channel);
    const expected = [...MARKET_TICKET_STAFF_ROLE_IDS, ...(typeId === 'buying_selling_spawners' ? [buyer] : [])];
    assert.deepEqual(resolveTicketAccessRoles(makeMember(staff).guild,definition).map(role=>role.id), expected);
    for (const roleId of MARKET_TICKET_STAFF_ROLE_IDS) {
      const member = makeMember(roleId);
      assert.equal(isStaffForTicket(member, definition), true);
      assert.equal(canRenameTicket(member, channel, ticket), true);
    }
    const junior = makeMember(juniorHelper);
    junior.roles.cache.set(staff, junior.guild.roles.cache.get(staff));
    assert.equal(isStaffForTicket(junior, definition), false);
    assert.equal(canRenameTicket(junior, channel, ticket), false);
  }
  for (const typeId of ['buying_selling_spawners','middleman','report_staff']) {
    const definition = TICKET_TYPES[typeId];
    const { channel,edits } = makeChannel(typeId);
    assert.ok(definition.pingRoles.includes(staff));
    assert.ok(definition.pingOnlyRoles.includes(staff));
    assert.ok(definition.welcomeMessage.includes('<@&'+staff+'>'));
    assert.equal(isStaffForTicket(makeMember(staff),definition),false);
    assert.equal(canRenameTicket(makeMember(staff),channel,getTicketFromChannel(channel)),false);
    await assert.rejects(addTicketUser(channel,makeMember(staff),{id:'345678901234567890',bot:false}),/support team role/);
    assert.equal(edits.length,0);
  }
  assert.deepEqual(resolveTicketAccessRoles(makeMember(staff).guild,TICKET_TYPES.report_staff).map(role=>role.id),['admin','headManager']);
  assert.equal(isStaffForTicket(makeMember('admin'),TICKET_TYPES.report_staff),true);
  assert.equal(isStaffForTicket(makeMember('headManager'),TICKET_TYPES.report_staff),true);
});

test('existing ticket reconciliation grants selected ranks and removes only previously allowed obsolete roles',async()=>{
  const removed=[],granted=[];
  const wanted=['ViewChannel','SendMessages','ReadMessageHistory','AttachFiles','EmbedLinks','UseApplicationCommands'];
  const originalOverwrite = (id,allow=1024n,type=0)=>({id,type,allow:{bitfield:allow,has:()=>false}});
  function channel(type,id) {
    const result=makeChannel(type).channel;
    result.id=id;
    const cache = new Map([
      ...[staff,juniorHelper,buyer,'other-role'].map(role=>[role,originalOverwrite(role)]),
      [owner,{id:owner,type:1,allow:{has:()=>true}}],
      ['existing-member',originalOverwrite('existing-member',1024n,1)],
    ]);
    cache.find=fn=>[...cache.values()].find(fn);
    result.permissionOverwrites={cache,async delete(role){ removed.push([id,role]);cache.delete(role); },async edit(role,flags){granted.push([id,role,flags]);cache.set(role,{type:0,allow:{has:()=>true,bitfield:1024n}});}};
    return result;
  }
  const selling=channel('buying_selling_spawners','selling');
  const middle=channel('middleman','middle');
  const report=channel('report_staff','report');
  const support=channel('support','support');
  const renamed=channel('middleman','renamed');renamed.name='renamed-ticket';
  const legacy=channel('middleman','legacy');legacy.topic='';legacy.name='mm-1234';legacy.parentId='middleman-category';
  const unrelated=channel('middleman','unrelated');unrelated.topic='';unrelated.name='staff-chat';unrelated.parent.name='Other';
  const denyOnly=channel('report_staff','denyOnly');denyOnly.permissionOverwrites.cache.set(staff,originalOverwrite(staff,0n));
  const guild=makeMember(staff).guild;
  guild.channels={cache:new Map([selling,middle,report,support,renamed,legacy,unrelated,denyOnly].map(c=>[c.id,c])),async fetch(){}};
  const client={guilds:{cache:new Map([['g',guild]])}};
  const result=await reconcileRestrictedTickets(client,{info(){},warn(){}});
  assert.deepEqual(result,{granted:20,removed:10,errors:0});
  assert.deepEqual(removed,[['middle',staff],['middle',juniorHelper],['middle',buyer],['report',staff],['renamed',staff],['renamed',juniorHelper],['renamed',buyer],['legacy',staff],['legacy',juniorHelper],['legacy',buyer]]);
  for(const [id,role,flags] of granted){
    assert.ok(['selling','middle','renamed','legacy'].includes(id));
    assert.ok(MARKET_TICKET_STAFF_ROLE_IDS.includes(role));
    assert.deepEqual(flags,Object.fromEntries(wanted.map(n=>[n,true])));
  }
  for(const c of [selling,middle,report,support,renamed,legacy,unrelated,denyOnly]){
    assert.ok(c.permissionOverwrites.cache.has('existing-member'));
    assert.ok(c.permissionOverwrites.cache.has('other-role'));
  }
  assert.ok(selling.permissionOverwrites.cache.has(buyer));
  assert.ok(support.permissionOverwrites.cache.has(staff));
  assert.ok(denyOnly.permissionOverwrites.cache.has(staff));
  assert.deepEqual(await reconcileRestrictedTickets(client,{info(){},warn(){}}),{granted:0,removed:0,errors:0});
});
