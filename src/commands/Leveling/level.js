import { SlashCommandBuilder, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { configured, progress, rewards } from '../../services/tigerLevels.js';

const command = (name, description) => new SlashCommandBuilder()
  .setName(name).setDescription(description).setDMPermission(false);
const target = required => option => option.setName('member').setDescription('Server member').setRequired(required);
const number = n => n.toLocaleString('en-US');

async function sendPanel(i, name, fallback, render) {
  try {
    const image = await render(await import('../../services/levelCard.js'));
    // Inline the full-width card instead of relying on the mobile attachment preview.
    const filename = name + '.png';
    return await i.editReply({
      embeds: [{ image: { url: 'attachment://' + filename } }],
      files: [{ attachment: image, name: filename,
      description: fallback.replaceAll('**', '').slice(0, 1024) }], allowedMentions: { parse: [] } });
  } catch (err) {
    console.warn('Level image unavailable', err.message);
    return i.editReply({ embeds: [{ color: 0x42b0af, description: fallback }], allowedMentions: { parse: [] } });
  }
}

async function execute(i) {
  if (!i.isChatInputCommand?.()) return;
  const sub = i.options.getSubcommand(false);
  const editing = i.commandName === 'xp' && sub !== 'view';
  const privateReply = content => i.reply({ content, flags: MessageFlags.Ephemeral });
  if (!configured(i.guild)) return privateReply('Level rewards are not configured here.');
  if (editing && !i.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    return privateReply('Only administrators can change XP or levels.');
  }
  const user = i.options.getUser('member', editing) || i.user;
  if (user.bot) return privateReply('Bots do not earn XP.');
  if (editing) await i.deferReply({ flags: MessageFlags.Ephemeral });
  else await i.deferReply();
  try {
    return await showResult(i, sub, editing, user);
  } catch (error) {
    if (editing) throw error;
    console.error('Level lookup failed', error);
    await i.deleteReply().catch(() => {});
    return i.followUp({ content: 'Could not load level data. Please try again.', flags: MessageFlags.Ephemeral });
  }
}

async function showResult(i, sub, editing, user) {
  const levels = i.client.tigerLevels;
  if (i.commandName === 'leaderboard') {
    const rows = await levels.top(i.guild);
    const lines = rows.map(([id, row], index) =>
      '**' + (index + 1) + '.** <@' + id + '> · Level ' + progress(row.total).level + ' · ' + number(row.total) + ' XP');
    if (!rows.length) return i.editReply('No XP earned yet.');
    const entries = await Promise.all(rows.map(async ([id, row]) => {
      const member = i.guild.members.cache?.get(id) || await i.guild.members.fetch(id).catch(() => null);
      return { name: member?.user.username || id, level: progress(row.total).level, total: row.total };
    }));
    return sendPanel(i, 'leaderboard', '**Tiger Market • Top 10**\n' + lines.join('\n'),
      cards => cards.leaderboardCard(entries));
  }
  const member = await i.guild.members.fetch(user.id);
  let result;
  try {
    result = await levels.update(member, sub || 'view', i.options.getInteger('amount') ?? 0);
  } catch (error) {
    if (editing && error instanceof RangeError) return i.editReply(error.message);
    throw error;
  }
  const { level, xp, needed, total, rank, failed } = result;
  const next = rewards.find(([at]) => at > level);
  const lines = [
    editing ? '**Level updated**' : '**Tiger Market • Level ' + level + '**',
    '<@' + member.id + '> · ' + (rank ? 'Rank #' + rank : 'Level ' + level),
    number(xp) + ' / ' + number(needed) + ' XP · ' + number(needed - xp) + ' XP to level ' + (level + 1),
    '**Total XP** ' + number(total),
    next ? 'Next reward at level ' + next[0] + ' · <@&' + next[1] + '>' : 'All level rewards earned.'
  ];
  if (!editing) return sendPanel(i, 'rank', lines.join('\n'), cards => cards.rankCard(member, result));
  if (failed?.length) lines.push('XP saved. Check Manage Roles and role order for ' + failed.join(', '));
  return i.editReply({ content: lines.join('\n'), allowedMentions: { parse: [] } });
}

function lookup(name) {
  return { global: true, data: command(name, 'Show a member’s level, XP and rank in this channel')
    .addUserOption(target(false)), execute };
}
const change = (name, desc, max = 1000000) => sub => sub.setName(name).setDescription(desc)
  .addUserOption(target(true)).addIntegerOption(o => o.setName('amount').setDescription('New value or amount')
    .setMinValue(name === 'add' || name === 'remove' ? 1 : 0).setMaxValue(max).setRequired(true));

const xp = command('xp', 'View XP or manage member progress')
  .addSubcommand(s => s.setName('view').setDescription('Show XP and level in this channel').addUserOption(target(false)))
  .addSubcommand(change('add', 'Admin • Give a member XP'))
  .addSubcommand(change('remove', 'Admin • Deduct XP and update level roles'))
  .addSubcommandGroup(g => g.setName('set').setDescription('Admin • Set progress')
    .addSubcommand(change('xp', 'Set XP within the current level', 100000000))
    .addSubcommand(change('level', 'Set a member to the beginning of a level', 1000)))
  .addSubcommandGroup(g => g.setName('reset').setDescription('Admin • Reset progress')
    .addSubcommand(s => s.setName('member').setDescription('Clear one member’s XP and level rewards')
      .addUserOption(target(true))));

export default lookup('level');
export const globalCommands = [
  lookup('rank'), { data: xp, execute },
  { data: command('leaderboard', 'Show the ten highest XP totals in this channel'), execute }
];
