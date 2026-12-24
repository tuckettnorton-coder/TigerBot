import { ApplicationCommandType, ContextMenuCommandBuilder, MessageFlags, PermissionFlagsBits,
  SlashCommandBuilder, Colors } from 'discord.js';
import { Mutex } from '../utils/mutex.js';
import { getGuildGiveaways, saveGiveaway } from '../utils/giveaways.js';
import { createGiveawayEmbed, createGiveawayButtons, giveawayStyle } from './giveawayService.js';
import { listGiveaways, manageGiveaway, startGiveaway } from './giveawayActions.js';

const manage = PermissionFlagsBits.ManageGuild;
const flags = MessageFlags.Ephemeral;
const titles = {
  ghelp: 'Show giveaway commands', gabout: 'About TigerBot giveaways', ginvite: 'Get the TigerBot invite',
  gping: 'Show bot latency', gcreate: 'Create a giveaway using a form', gstart: 'Start a giveaway',
  gend: 'End an active giveaway and draw winners', gdelete: 'Delete a giveaway without a draw',
  glist: 'List active giveaways', greroll: 'Draw new winners', gsettings: 'View or change giveaway settings',
};
const general = new Set(['ghelp','gabout','ginvite','gping']);
function definition(name) {
  const cmd = new SlashCommandBuilder().setName(name).setDescription(titles[name]).setDMPermission(false);
  if (!general.has(name)) cmd.setDefaultMemberPermissions(manage);
  if (name === 'gstart') cmd
    .addStringOption(o => o.setName('duration').setDescription('Examples: 10m, 2 hours, 1d').setRequired(true))
    .addIntegerOption(o => o.setName('winners').setDescription('Number of winners').setRequired(true).setMinValue(1).setMaxValue(50))
    .addStringOption(o => o.setName('prize').setDescription('Prize').setRequired(true).setMaxLength(128));
  if (['gend','gdelete','greroll'].includes(name)) cmd.addStringOption(o =>
    o.setName('giveaway_id').setDescription('Giveaway message ID').setRequired(true).setAutocomplete(true));
  if (name === 'greroll') cmd.addIntegerOption(o => o.setName('count').setDescription('New winners (default 1)').setMinValue(1).setMaxValue(10));
  if (name === 'gsettings') cmd
    .addSubcommand(s => s.setName('show').setDescription('View current settings'))
    .addSubcommandGroup(group => group.setName('set').setDescription('Change giveaway appearance')
      .addSubcommand(s => s.setName('color').setDescription('Set active embed color')
        .addStringOption(o => o.setName('hex').setDescription('Color code or name').setRequired(true)))
      .addSubcommand(s => s.setName('emoji').setDescription('Set the entry button')
        .addStringOption(o => o.setName('emoji').setDescription('Emoji or text').setRequired(true).setMaxLength(64))));
  return cmd;
}

async function settings(i) {
  await i.deferReply({ flags });
  return Mutex.runExclusive('giveaway-style:' + i.guildId, async () => {
    const style = await giveawayStyle(i.client, i.guildId);
    const sub = i.options.getSubcommand();
    if (sub === 'color') {
      const raw = i.options.getString('hex').trim().replace(/^#|^0x/i, '');
      const color = /^[a-f0-9]{6}$/i.test(raw) ? parseInt(raw, 16) :
        Object.entries(Colors).find(([key]) => key.toLowerCase() === raw.toLowerCase())?.[1];
      if (color === undefined) return i.editReply('Use a color like #FFAA00 or Blue.');
      style.color = color;
    }
    if (sub === 'emoji') {
      const value = i.options.getString('emoji').trim();
      const custom = value.match(/^<a?:\w+:(\d+)>/);
      if (!value || (custom && !i.guild.emojis.cache.has(custom[1])) || value.replace(/^<a?:\w+:\d+>/, '').trim().length > 32) {
        return i.editReply('Choose a server emoji, a standard emoji or up to 32 characters of text.');
      }
      style.emoji = value;
    }
    if (sub !== 'show' && await i.client.db.set('giveaway-style:' + i.guildId, style) === false) {
      return i.editReply('Settings could not be saved.');
    }
    return i.editReply({ embeds: [{ title: 'Giveaway settings', color: style.color,
      description: 'Color  **#' + style.color.toString(16).padStart(6, '0').toUpperCase() + '**\nEntry button  ' + style.emoji +
        '\nLanguage  ' + i.guild.preferredLocale, footer: { text: 'Applies to new giveaways' } }] });
  });
}

// Discord checks the command grant on invocation. Carry that authority
// only to this user's one form, in the original guild and channel.
const forms = new Map();
async function form(i) {
  const key = 'gw:create:' + i.id;
  const entry = { guild: i.guildId, channel: i.channel.id, user: i.user.id };
  forms.set(key, entry);
  const timeout = setTimeout(() => forms.delete(key), 10 * 60_000);
  timeout.unref();
  entry.timeout = timeout;
  const field = (custom_id, label, max_length, extra = {}) => ({ type: 1, components: [
    { type: 4, custom_id, label, max_length, style: 1, required: true, ...extra },
  ] });
  return i.showModal({ title: 'Create a Giveaway', custom_id: key, components: [
    field('time', 'Duration', 64, { placeholder: 'Ex: 10 minutes' }),
    field('winners', 'Number of Winners', 2, { value: '1' }), field('prize', 'Prize', 128),
    field('description', 'Description', 1000, { required: false, style: 2 }),
  ] });
}

export async function giveawayComponent(i) {
  const [, action, id] = i.customId.split(':');
  if (action === 'create' && i.isModalSubmit()) {
    const entry = forms.get(i.customId);
    if (!entry || entry.user !== i.user.id || entry.guild !== i.guildId || entry.channel !== i.channel?.id) {
      return i.reply({ flags, content: 'This form is unavailable. Run /gcreate again.' });
    }
    clearTimeout(entry.timeout);
    forms.delete(i.customId);
    const read = name => i.fields.getTextInputValue(name);
    return startGiveaway(i, { duration: read('time'), winners: read('winners'), prize: read('prize'), description: read('description') });
  }
  if (action !== 'leave' || !i.isButton()) return i.reply({ flags, content: 'This control is unavailable.' });
  await i.deferUpdate();
  return Mutex.runExclusive('giveaway:' + id, async () => {
    const g = (await getGuildGiveaways(i.client, i.guildId)).find(item => item.messageId === id);
    const done = content => i.editReply({ content, components: [], embeds: [] });
    if (!g || g.ended || g.isEnded || Date.parse(g.endsAt) <= Date.now()) return done('This giveaway has ended.');
    if (!g.participants.includes(i.user.id)) return done('You have already left.');
    const next = { ...g, participants: g.participants.filter(user => user !== i.user.id) };
    await saveGiveaway(i.client, i.guildId, next);
    await done('You left the giveaway.');
    await i.channel.messages.edit(id, { embeds: [createGiveawayEmbed(next)], components: [createGiveawayButtons(false, next)] })
      .catch(error => console.warn('Could not update entry count', error));
  });
}

async function execute(i) {
  const name = i.commandName;
  const reply = content => i.reply({ flags, content });
  if (name === 'ghelp') return reply(Object.entries(titles).map(([k, v]) => '**/' + k + '**  ' + v).join('\n') +
    '\nRight-click an ended panel → Apps → Reroll Giveaway.');
  if (name === 'gabout') return reply('TigerBot giveaways • One entry per member. Press the entry button again to leave. Check the giveaway rules for channel claim times. Other channels allow 24 hours.');
  if (name === 'ginvite') return reply('Invite TigerBot: <https://discord.com/oauth2/authorize?client_id=' + i.client.user.id + '&scope=bot%20applications.commands>');
  if (name === 'gping') return reply('Pong! ' + i.client.ws.ping + ' ms');
  const delegated = i.guild && !i._isPrefixCommand && (name === 'Reroll Giveaway'
    ? i.isMessageContextMenuCommand?.() === true : i.isChatInputCommand?.() === true);
  if (!delegated && !i.memberPermissions?.has(manage)) return reply('You need access to this giveaway command.');
  if (name === 'gsettings') return settings(i);
  if (name === 'gcreate') return form(i);
  if (name === 'gstart') return startGiveaway(i, {
    duration: i.options.getString('duration'), winners: i.options.getInteger('winners'), prize: i.options.getString('prize'),
  });
  if (name === 'glist') return listGiveaways(i);
  const menu = name === 'Reroll Giveaway';
  const id = menu ? i.targetId : i.options.getString('giveaway_id').trim();
  const action = menu ? 'reroll' : name.slice(1);
  const count = menu ? 1 : name === 'greroll' ? i.options.getInteger('count') ?? 1 : undefined;
  await i.deferReply({ flags });
  return i.editReply(await manageGiveaway(i.client, i.guildId, id, action, count));
}

async function autocomplete(i) {
  if (!i.guild || !i.isAutocomplete?.()) return i.respond([]);
  const q = i.options.getFocused().toLowerCase();
  const ended = i.commandName === 'greroll';
  const list = await getGuildGiveaways(i.client, i.guildId);
  return i.respond([...list].reverse().filter(g => Boolean(g.ended || g.isEnded) === ended &&
    (g.prize.toLowerCase().includes(q) || g.messageId.includes(q))).slice(0, 25)
    .map(g => ({ name: g.prize.slice(0, 72) + ' · ' + g.messageId, value: g.messageId })));
}

export const giveawayCommands = [
  ...Object.keys(titles).map(definition),
  new ContextMenuCommandBuilder().setName('Reroll Giveaway').setType(ApplicationCommandType.Message)
    .setDMPermission(false).setDefaultMemberPermissions(manage),
].map(data => ({ data, execute, autocomplete, useDiscordCommandPermissions: true, category: 'Community', slashOnly: true }));
