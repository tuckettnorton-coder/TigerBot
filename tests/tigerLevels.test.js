import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryStorage } from '../src/utils/memoryStorage.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TigerLevels, rewards, floorXP, progress, cost, words } from '../src/services/tigerLevels.js';
import command, { globalCommands } from '../src/commands/Leveling/level.js';

function fixture() {
  const data = new Map(), members = new Map();
  const db = {
    get: async key => data.get(key),
    list: async prefix => [...data.keys()].filter(k => k.startsWith(prefix)),
    set: async (key, row) => { data.set(key, structuredClone(row)); return true; }
  };
  const guild = { id: '1', members: { list: async () => members, fetch: async id => members.get(id) },
    roles: { cache: new Map(rewards.map(([,id]) => [id, { editable: true }])) } };
  const add = (id, ...levels) => {
    const cache = new Set(rewards.filter(([l]) => levels.includes(l)).map(([,r]) => r));
    const m = { id, guild, user: { id }, roles: { cache, add: r => cache.add(r), remove: r => cache.delete(r) } };
    members.set(id, m);
    return m;
  };
  return { guild, add, db, data, bot: new TigerLevels(db) };
}

test('increasing steps with exact rollover', () => {
  assert.deepEqual([0,1,2,5,9].map(cost), [5,10,20,250,1500]);
  for (let n = 1; n <= 40; n++) {
    assert.ok(cost(n) > cost(n-1));
    assert.equal(progress(floorXP(n)-1).level, n-1);
    assert.equal(progress(floorXP(n)).xp, 0);
    assert.equal(progress(floorXP(n)).level, n);
  }
});

test('all seven milestones seed once, preserve higher progress and restore roles', async () => {
  const {guild, add, bot, db, data} = fixture();
  const people = rewards.map(([n]) => add(String(n), 1, n));
  const old = add('99', 3);
  data.set('guild:1:leveling:users:99', { level: 5, xp: 7 });
  await bot.scan(guild);
  for (const m of people) assert.equal((await bot.update(m)).total, floorXP(+m.id));
  assert.equal((await bot.update(old)).total, floorXP(5)+7);
  const m = people[3];
  await bot.update(m, 'add', 19);
  m.roles.cache.clear();
  const restarted = new TigerLevels(db);
  await restarted.scan(guild);
  assert.equal((await restarted.update(m)).xp, 19);
  assert.equal(m.roles.cache.size, 4);
  assert.equal((await restarted.top(guild))[0][0], '30');
});

test('per-word chat, booster carry, concurrency and persistent cooldown', async () => {
  const {guild, add, bot, db} = fixture();
  const m = add('2');
  m.roles.cache.add('1531164375472144455');
  assert.equal(words('ok yes yes <@123> https://example.org 1234'), 1);
  const msg = { channelId: '1504946935197597878', member:m, guild, author:m.user, content:'one two three four five', createdTimestamp:100000 };
  await Promise.all([bot.message(msg),bot.message(msg)]);
  assert.equal((await bot.update(m)).total,5);
  const fresh = new TigerLevels(db);
  assert.equal(await fresh.message({...msg, createdTimestamp:159999}),undefined);
  assert.equal((await fresh.message({...msg, createdTimestamp:160000})).total,11);
  assert.equal(await fresh.message({...msg, webhookId:'3', createdTimestamp:220000}),undefined);
});

test('admin changes cross tiers, reset persists, failed writes never grant roles', async () => {
  const {bot, add, db} = fixture();
  const m = add('7');
  await bot.update(m,'level',10);
  assert.equal(m.roles.cache.size,4);
  await bot.update(m,'remove',1);
  assert.equal(m.roles.cache.size,3);
  await assert.rejects(bot.update(m,'xp',1500),RangeError);
  await bot.update(m,'member');
  assert.equal(m.roles.cache.size,0);
  assert.equal((await new TigerLevels(db).update(m)).total,0);
  db.set = async () => false;
  await assert.rejects(bot.update(m,'add',100));
  assert.equal((await bot.update(m)).total,0);
});

test('four public level panels without buttons, with private edits and errors', async () => {
  const {guild, add, bot} = fixture();
  const member = add('4');
  const all = [command,...globalCommands];
  assert.deepEqual(all.map(c => c.data.toJSON().name), ['level','rank','xp','leaderboard']);
  const i = { guild, user:member.user, client:{tigerLevels:bot}, isChatInputCommand:()=>true,
    memberPermissions:{has:()=>false}, deferReply:async opts=>assert.equal(opts?.flags,undefined),
    reply:async opts=>{ assert.equal(opts.flags,64); return opts.content; },
    editReply:async value=>value, options:{getSubcommand:()=>null, getUser:()=>null, getInteger:()=>null} };
  await bot.update(member, 'add', 3);
  for (const c of all) {
    const name = c.data.name;
    i.options.getSubcommand = () => name === 'xp' ? 'view' : null;
    const reply = await c.execute({...i,commandName:name});
    const [file] = reply.files;
    assert.equal(reply.components, undefined);
    assert.deepEqual(reply.embeds, [{ image: { url: 'attachment://' + file.name } }]);
    assert.equal(file.attachment.toString('ascii', 1, 4), 'PNG');
    assert.equal(file.attachment.readUInt32BE(16), 800);
    assert.equal(file.attachment.readUInt32BE(20), name === 'leaderboard' ? 151 : 200);
    assert.match(file.description, /Level 0/);
  }
  for (const name of ['add','remove','level','xp','member']) {
    i.options.getSubcommand = () => name;
    assert.match(await all[2].execute({...i,commandName:'xp'}),/administrators/);
  }
  i.options.getSubcommand = () => 'add';
  const result = await all[2].execute({...i, commandName:'xp', memberPermissions:{has:()=>true},
    deferReply:async opts=>assert.equal(opts.flags,64)});
  assert.match(result.content, /Level updated/);
  i.options.getSubcommand = () => null;
  i.options.getUser = () => ({ bot:true });
  assert.match(await command.execute({...i,commandName:'level'}), /Bots do not earn XP/);
});

test('exact booster role, stored bonus carry, level roles and cooldown survive a file restart', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tiger-xp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = join(dir, 'levels.json');
  const { add, guild } = fixture();
  const m = add('123', 3);
  const booster = '1531164375472144455';
  const first = new TigerLevels(new MemoryStorage({ filePath }));
  m.premiumSinceTimestamp = 1;
  const base = floorXP(3);
  assert.equal((await first.update(m, 'chat', 10, 100000)).total, base + 10);
  m.roles.cache.add(booster);
  assert.equal((await first.update(m, 'chat', 5, 160000)).total, base + 15);
  await first.sync(m);
  m.roles.cache.delete(rewards[1][1]);
  const second = new TigerLevels(new MemoryStorage({ filePath }));
  await second.scan(guild);
  assert.ok(m.roles.cache.has(rewards[1][1]));
  assert.equal(await second.update(m, 'chat', 5, 219999), undefined);
  assert.equal((await second.update(m, 'chat', 5, 220000)).total, base + 21);
  m.roles.cache.delete(booster);
  assert.equal((await second.update(m, 'chat', 10, 280000)).total, base + 31);
});

test('startup paginates REST members without gateway requests or partial imports', async () => {
  const { Collection } = await import('discord.js');
  const { guild, add, bot, data } = fixture();
  const first = new Collection();
  const last = add('1001', 15);
  first.set('1', add('1', 3));
  for (let n = 2; n <= 1000; n++) first.set(String(n), { user: { bot: true } });
  guild.members.fetch = () => assert.fail('Unexpected gateway request');
  let fail = true;
  const calls = [];
  guild.members.list = async ({ after, limit }) => {
    assert.equal(limit, 1000);
    calls.push(after);
    if (!after) return first;
    if (fail) throw new Error('second page unavailable');
    return new Collection([[last.id, last]]);
  };
  await assert.rejects(bot.scan(guild), /second page unavailable/);
  assert.equal(data.size, 0);
  fail = false;
  await bot.scan(guild);
  assert.deepEqual(calls, [undefined, '1000', undefined, '1000']);
  assert.deepEqual((await bot.top(guild)).map(([id,r]) => [id,r.total]),
    [['1001', floorXP(15)], ['1', floorXP(3)]]);
});

test('only the three exact XP channels count and ignored messages never consume cooldown', async () => {
  const {guild, add, bot, data} = fixture();
  const member = add('123');
  const msg = { member, guild, author: member.user, content: 'hello world', createdTimestamp: 100000 };
  for (const channelId of ['999', undefined, '1504946935197597879']) {
    await bot.message({ ...msg, channelId, channel: { parentId: '1504946935197597878' } });
  }
  assert.equal(data.size, 0);
  const channels = ['1504946935197597878', '1526319312078372974', '1583210226184626236'];
  for (const [index, channelId] of channels.entries()) {
    const createdTimestamp = msg.createdTimestamp + index * 60000;
    await bot.message({ ...msg, channelId: '999', createdTimestamp });
    const result = await bot.message({ ...msg, channelId, createdTimestamp });
    assert.equal(result.total, (index + 1) * 2);
  }
});
