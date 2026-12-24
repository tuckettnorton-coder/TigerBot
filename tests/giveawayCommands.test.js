import test from 'node:test';
import assert from 'node:assert/strict';
import { giveawayCommands, giveawayComponent } from '../src/services/giveawayCommands.js';
import { creditHost, durationMs, manageGiveaway } from '../src/services/giveawayActions.js';
import { giveawayJoinHandler, giveawayViewHandler } from '../src/handlers/giveawayButtons.js';
import { processGiveawaySchedules } from '../src/services/giveawayScheduler.js';
import { getGuildGiveaways, saveAutoGiveaway, saveGiveaway } from '../src/utils/giveaways.js';
import { TeamStats, roles } from '../src/services/teamStats.js';
import legacy from '../src/commands/Community/giveaway.js';

const commands = new Map(giveawayCommands.map(c => [c.data.name, c]));
const host = '111111111111111111';
function setup() {
  const data = new Map(), messages = [], answers = [];
  const db = { get: k => structuredClone(data.get(k)), set(k, v) { data.set(k, structuredClone(v)); return true; } };
  const guild = { id: 'guild', members: { cache: new Map([[host, { roles: { cache: new Set(Object.values(roles)) } }]]) } };
  const channel = { guildId: guild.id, id: 'channel', isTextBased: () => true,
    messages: { fetch: async id => typeof id === 'object' ? new Map() : messages.find(m => m.id === id),
      edit: async (id, v) => (await channel.messages.fetch(id)).edit(v) },
    async send(payload) {
      const m = { ...payload, id: String(100 + messages.length), async edit(v) { Object.assign(m, v); return m; },
        async delete() { m.deleted = true; } };
      messages.push(m);
      return m;
    },
  };
  const client = guild.client = { db, guilds: { cache: new Map([[guild.id, guild]]) }, user: { id: 'bot' },
    channels: { fetch: async () => channel }, teamStats: new TeamStats() };
  let sequence = 0;
  const input = (commandName, args = {}) => ({
    client, channel, guildId: guild.id, guild, commandName, id: String(++sequence), user: { id: host },
    options: { getString: k => args[k], getInteger: k => args[k], getChannel: () => channel, getSubcommand: () => args.sub },
    memberPermissions: { has: () => true }, inGuild: () => true,
    deferReply: async () => {}, deferUpdate: async () => {}, reply: async v => answers.push(v),
    editReply: async v => answers.push(v), showModal: async v => answers.push(v),
  });
  const run = (name, args) => commands.get(name).execute(input(name, args));
  const list = () => getGuildGiveaways(client, guild.id);
  const points = async (team = 'staff') => (await client.teamStats.book(guild).report(team)).users.get(host)?.score || 0;
  return { run, list, input, messages, answers, points, client, guild, channel };
}

test('public command names and durations match the giveaway setup', () => {
  for (const name of ['gcreate','gstart','gend','greroll','glist','gdelete','gsettings','ghelp','gabout','ginvite','gping','Reroll Giveaway']) {
    assert.equal(commands.get(name).data.toJSON().name, name);
  }
  for (const [s, ms] of [['30s',30000],['30',30000],['10 minutes',600000],['1h30m',5400000],['2 days',172800000],['0s',0],['1h!',0]]) {
    assert.equal(durationMs(s), ms);
  }
});

test('publish, enter, leave, draw once, reroll and view summary without awarding extra points', async () => {
  const { run, input, messages, answers, client, list, points, guild } = setup();
  await run('gstart', { duration: '10m', winners: 1, prize: '100M' });
  const m = messages[0], embed = m.embeds[0].toJSON();
  assert.equal(embed.title, '100M');
  assert.equal(embed.color, 0x5865f2);
  assert.match(embed.description, /Ends: <t:\d+:R> \(<t:\d+:f>\)\nHosted by: <@111111111111111111>\nEntries: \*\*0\*\*\nWinners: \*\*1\*\*/);
  assert.equal(m.components[0].toJSON().components[0].emoji.name, '🎉');
  await creditHost(client, (await list())[0]);
  const join = id => giveawayJoinHandler.execute({ ...input(), user: { id }, message: m }, client);
  await Promise.all(['a','b','c'].map(join));
  assert.equal((await list())[0].participants.length, 3);
  await giveawayComponent({ ...input(), user: { id: 'c' }, customId: 'gw:leave:' + m.id, isButton: () => true });
  assert.deepEqual((await list())[0].participants, ['a','b']);
  await Promise.all([run('gend', { giveaway_id: m.id }), run('gend', { giveaway_id: m.id })]);
  assert.equal(messages.length, 2);
  assert.equal(m.embeds[0].toJSON().color, 0x2f3136);
  assert.equal(m.components[0].toJSON().components[0].label, 'Giveaway Summary');
  const first = (await list())[0].winnerIds[0];
  await commands.get('Reroll Giveaway').execute({ ...input('Reroll Giveaway'), targetId: m.id });
  assert.notEqual(first, (await list())[0].winnerIds[0]);
  await run('greroll', { giveaway_id: m.id });
  assert.equal(messages.length, 3);
  await giveawayViewHandler.execute({ ...input(), message: m }, client);
  assert.equal(answers.at(-1).flags, 64);
  assert.equal(JSON.parse(answers.at(-1).files[0].attachment).entries.length, 2);
  assert.equal(await points(), 1);
  assert.equal(await points('builder'), 0);
  assert.match(await manageGiveaway(client, guild.id, m.id, 'delete'), /already ended/);
});

test('modal, persisted style, legacy start, deletion, permissions and failed saves', async () => {
  const { run, list, input, messages, answers, points, client } = setup();
  await run('gsettings', { sub: 'color', hex: '#FFA500' });
  await run('gsettings', { sub: 'emoji', emoji: 'Join' });
  await run('gcreate');
  const modal = answers.at(-1);
  assert.equal(modal.components.length, 4);
  await giveawayComponent({ ...input(), customId: modal.custom_id, isModalSubmit: () => true,
    fields: { getTextInputValue: k => ({ time: '1 hour', prize: 'Prize', winners: '2', description: 'Good luck' })[k] } });
  assert.equal(messages[0].embeds[0].toJSON().color, 0xffa500);
  assert.equal(messages[0].components[0].toJSON().components[0].label, 'Join');
  await run('gdelete', { giveaway_id: messages[0].id });
  assert.equal(messages[0].deleted, true);
  assert.equal((await list()).length, 0);
  const options = { sub: 'start', duration: '1d', winners: 1, prize: 'New prize' };
  await legacy.execute(input('giveaway', options), {}, client);
  assert.equal(await points(), 2);
  await commands.get('gstart').execute({ ...input('gstart', options), memberPermissions: { has: () => false } });
  assert.equal(messages.length, 2);
  client.db.set = () => false;
  await assert.rejects(run('gstart', options), /confirm/);
  assert.equal(messages[2].deleted, true);
  assert.equal(await points(), 2);
});

test('automatic posts credit the schedule creator once and keep the 24-hour claim button', async () => {
  const { client, guild, list, points, messages } = setup();
  const auto = { guildId: guild.id, channelId: 'channel', hostId: host, id: 'auto-1', durationMs: 60000,
    repeatMs: 3600000, enabled: true, nextRunAt: new Date().toISOString(), prize: 'Prize', winnerCount: 1 };
  await saveAutoGiveaway(client, guild.id, auto);
  await processGiveawaySchedules(client);
  await saveAutoGiveaway(client, guild.id, auto);
  await processGiveawaySchedules(client);
  assert.equal(messages.length, 1);
  assert.equal(await points(), 1);
  const g = (await list())[0];
  await saveGiveaway(client, guild.id, { ...g, participants: ['222222222222222222'], endsAt: new Date(Date.now()-1).toISOString() });
  await processGiveawaySchedules(client);
  assert.match(messages[1].components[0].toJSON().components[0].custom_id, /^auto_giveaway_claim:/);
  assert.equal(await points(), 1);
});

test('Discord-delegated giveaway forms are private and single use, delete works without Manage Server', async () => {
  const { input, answers, messages, list } = setup();
  const delegated = name => ({ ...input(name), isChatInputCommand: () => true, memberPermissions: { has: () => false } });
  await commands.get('gcreate').execute(delegated('gcreate'));
  const submit = { ...input(), memberPermissions: { has: () => false }, customId: answers.at(-1).custom_id,
    isModalSubmit: () => true, fields: { getTextInputValue: key => ({ time: '1d', prize: 'Prize', winners: '1' })[key] } };
  await giveawayComponent({ ...submit, user: { id: 'impostor' } });
  await giveawayComponent({ ...submit, channel: { id: 'other' } });
  assert.equal(messages.length, 0);
  await giveawayComponent(submit);
  await giveawayComponent(submit);
  assert.equal(messages.length, 1);
  const del = delegated('gdelete');
  del.options.getString = () => messages[0].id;
  await commands.get('gdelete').execute({ ...del, _isPrefixCommand: true });
  assert.equal((await list()).length, 1);
  await commands.get('gdelete').execute(del);
  assert.equal((await list()).length, 0);
});

test('permission guard honors only the corresponding Discord application command, never prefix', async () => {
  const { enforceDefaultCommandPermissions } = await import('../src/utils/permissionGuard.js');
  const sponsor = (await import('../src/commands/Community/sponsor.js')).default;
  const auto = (await import('../src/commands/Community/auto-giveaway.js')).default;
  const { input } = setup();
  for (const command of [sponsor, auto, legacy, ...giveawayCommands]) {
    const name = command.data.name;
    const i = { ...input(name), isChatInputCommand: () => name !== 'Reroll Giveaway',
      isMessageContextMenuCommand: () => name === 'Reroll Giveaway', memberPermissions: { has: () => false },
      member: { id: host, permissions: { has: () => false } } };
    assert.equal(await enforceDefaultCommandPermissions(i, command, { source: 'interactionCreate' }), true, name);
  }
});
