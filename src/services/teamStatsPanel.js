import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { chats, roles, teamsOf } from './teamStats.js';

const names = { staff: 'Staff', builder: 'Builder' };
const periods = { 0: 'Since reset', 1: 'Last 24 hours', 7: 'Last 7 days', 30: 'Last 30 days', 90: 'Last 90 days' };
const size = 10;
const row = (...components) => ({ type: 1, components });
const button = (custom_id, label, disabled = false, style = 2) => ({ type: 2, custom_id, label, disabled, style });
const menu = (custom_id, placeholder, options) => row({ type: 3, custom_id, placeholder, options });
const admin = i => i.memberPermissions?.has(PermissionFlagsBits.Administrator);
const canReadStats = member => Object.values(roles).some(id => member?.roles?.cache?.has(id));
const canView = (i, team) => Object.hasOwn(roles, team) && (admin(i) || canReadStats(i.member));

// Track only currently editable ephemeral panels. The journal stays keyed
// by member ID and is never rewritten when someone leaves a team.
const panels = new Map();
function forget(id) {
  clearTimeout(panels.get(id)?.timer);
  panels.delete(id);
}

export async function updateRosters(guild, changedId, changedTeams) {
  const updates = [];
  for (const [id, panel] of panels) {
    const { i, team, days, page, user } = panel;
    if (guild.id !== i.guild.id || (!changedTeams.includes(team) && changedId !== i.user.id)) continue;
    const viewer = guild.members.cache.get(i.user.id);
    if (!viewer || (!canReadStats(viewer) && !viewer.permissions?.has(PermissionFlagsBits.Administrator))) {
      forget(id);
      updates.push(i.deleteReply().catch(() => {}));
      continue;
    }
    updates.push(render(i, team, days, page, user, panel).catch(() => {
      if (panels.get(id) === panel) forget(id);
    }));
  }
  await Promise.all(updates);
}
const privateReply = (i, content) => i.reply({ content, flags: MessageFlags.Ephemeral });
const done = content => ({ content, embeds: [], components: [], allowedMentions: { parse: [] } });

export function removeOption(sub) {
  return sub.setName('remove').setDescription('Deduct team points (admins only)')
    .addUserOption(o => o.setName('user').setDescription('Member').setRequired(true))
    .addIntegerOption(o => o.setName('amount').setDescription('Points to deduct').setMinValue(1).setRequired(true))
    .addStringOption(o => o.setName('team').setDescription('Leaderboard').setRequired(true)
      .addChoices(...Object.entries(names).map(([value, name]) => ({ name, value }))))
    .addStringOption(o => o.setName('reason').setDescription('Reason for the record').setMaxLength(200));
}

export async function deduct(i) {
  if (!i.guild || !admin(i)) return privateReply(i, 'Only administrators can remove points.');
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const user = i.options.getUser('user', true).id;
  const team = i.options.getString('team', true);
  const amount = i.options.getInteger('amount', true);
  const ok = await i.client.teamStats.book(i.guild).adjust({
    kind: 'deduct', teams: [team], user, amount, actor: i.user.id, id: i.id, reason: i.options.getString('reason'),
  });
  return i.editReply(done(ok ? 'Removed **' + amount + '** ' + names[team] + ' points from <@' + user + '>.'
    : 'No change. Check the current balance and enter an amount up to that balance.'));
}

async function membershipError(guild, team, target) {
  if (!target) return;
  try {
    const member = await guild.members.fetch({ user: target, force: true });
    if (teamsOf(member).includes(team)) return;
  } catch (error) {
    if (error.code !== 10007) return 'Could not verify team membership. No stats changed.';
  }
  return "Oops! This person isn't on the " + names[team] + ' Team.';
}

export async function requestReset(i) {
  if (!i.guild || !admin(i)) return privateReply(i, 'Only administrators can reset points.');
  const team = i.options.getString('team', true);
  if (!Object.hasOwn(roles, team)) return privateReply(i, 'Select Staff or Builder.');
  const target = i.options.getUser('user')?.id;
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const error = await membershipError(i.guild, team, target);
  if (error) return i.editReply(done(error));
  const prefix = ['team', i.user.id, team, 0, 0, i.id].join(':');
  const scope = target ? '<@' + target + '> only' : 'the entire team, including former members';
  return i.editReply({
    content: 'Reset **' + names[team] + '** scores and activity for ' + scope + '? Peaks and deduction history are kept.',
    allowedMentions: { parse: [] },
    components: [row(button(prefix + ':reset:' + (target || 'all'), 'Confirm reset', false, 4),
      button(prefix + ':dismiss', 'Cancel'))],
  });
}

export async function openStats(i, team) {
  if (!i.guild || !canView(i, team)) return privateReply(i, 'Only Staff Team, Build Team and administrators can view team stats.');
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  // Offline members with no activity belong in the rankings too.
  if (i.guild.members.cache.size < i.guild.memberCount) await i.guild.members.fetch().catch(() => {});
  return render(i, team);
}

export async function navigate(i) {
  const [, owner, team, days, page, user, action, scope] = i.customId.split(':');
  if (owner !== i.user.id || !canView(i, team)) return privateReply(i, 'This panel is private.');
  if (action === 'reset' && !admin(i)) return privateReply(i, 'Only administrators can reset points.');
  await i.deferUpdate();
  if (action === 'dismiss') {
    forget(i.message?.id);
    return i.deleteReply();
  }
  if (action === 'reset') {
    const target = scope === 'all' ? null : scope;
    if (target !== null && !/^\d{1,20}$/.test(target)) return i.editReply(done('Please run /statsreset again.'));
    const error = await membershipError(i.guild, team, target);
    if (error) return i.editReply(done(error));
    const ok = await i.client.teamStats.book(i.guild).adjust({
      kind: 'reset', user: target, teams: [team], actor: owner, id: 'reset:' + user,
    });
    return i.editReply(done(ok ? names[team] + ' scores reset' + (target ? ' for <@' + target + '>' : '') + '. History retained.' : 'Already reset.'));
  }
  return render(i, team, action === 'period' ? Number(i.values[0]) : Number(days),
    action === 'period' ? 0 : Number(page) + (action === 'next') - (action === 'prev'),
    action === 'member' ? i.values[0] : action === 'back' ? '' : user);
}

async function render(i, team, days = 0, page = 0, user = '', current = null) {
  const { users, reset } = await i.client.teamStats.book(i.guild).report(team, days);
  const ranks = [...i.guild.members.cache.values()].filter(m => !m.user.bot && teamsOf(m).includes(team))
    .map(m => ({ id: m.id, name: m.displayName, net: users.get(m.id)?.net || 0 }))
    .sort((a, b) => b.net - a.net || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const pages = Math.max(1, Math.ceil(ranks.length / size));
  const index = ranks.findIndex(m => m.id === user);
  if (index < 0) user = '';
  page = index >= 0 ? Math.floor(index / size) : Math.min(pages - 1, Math.max(0, page));
  const slice = ranks.slice(page * size, (page + 1) * size);
  const id = action => ['team', i.user.id, team, days, page, user, action].join(':');
  const period = days ? periods[days] : reset ? 'Since reset' : 'All time';
  const embed = { color: 0xffbb32, title: names[team] + (user ? ' activity' : ' leaderboard') + '  •  ' + period,
    footer: { text: 'Page ' + (page + 1) + ' of ' + pages + '  •  ' + ranks.length + ' members' } };
  if (!user) {
    embed.description = slice.map(({ id, net }, j) =>
      '**' + (page * size + j + 1) + '.**  <@' + id + '>  ·  **' + net + '** pts').join('\n') || 'No team members found.';
  } else {
    const u = users.get(user);
    const c = u?.counts || {};
    const minutes = Math.floor((u?.voice || 0) / 60000);
    const field = (name, lines) => ({ name, value: lines.join('\n'), inline: true });
    const lines = labels => Object.entries(labels).map(([k, text]) => text + '  **' + (c[k] || 0) + '**');
    embed.description = '**#' + (index + 1) + '**  <@' + user + '>  ·  **' + (u?.net || 0) + ' pts** in period';
    embed.fields = [
      field('Tickets', lines({ first: 'First replies', rename: 'Renames', request: 'Close requests', close: 'Direct closes' })),
      ...(team === 'staff' ? [
        field('Moderation', lines({ warn: 'Warnings', timeout: 'Timeouts', kick: 'Kicks', ban: 'Bans', banRequest: 'Ban requests' })),
        field('Roles', lines({ give: 'Given', remove: 'Removed', tempgive: 'Temp given', tempremove: 'Temp removed' })),
      ] : []),
      field('Chat', [...lines({ message: 'Qualifying messages', chatPoints: 'Points' }), ...chats.map(ch => '<#' + ch + '>  ' + (c[ch] || 0))]),
      field('Activity', ['Voice  **' + Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm**', ...lines({ voicePoints: 'Voice points', ...(team === 'staff' ? { giveaway: 'Giveaways hosted' } : {}), absence: 'Absences', deduct: 'Points removed' })]),
      field('Overall', ['Current  **' + (u?.score || 0) + '**', 'Best ever  **' + (u?.peak || 0) + '**', 'Removed ever  **' + (u?.removed || 0) + '**']),
    ];
  }
  if (reset) embed.description += '\n-# Activity since <t:' + Math.floor(reset / 1000) + ':d> at the earliest';
  const components = [menu(id('period'), 'Time range', Object.entries(periods).map(([value, label]) =>
    ({ value, label: !reset && value === '0' ? 'All time' : label, default: +value === days })))];
  if (slice.length) components.push(menu(id('member'), 'View user', slice.map((m, j) =>
    ({ value: m.id, label: (page * size + j + 1) + '. ' + m.name + ' · ' + m.net + ' pts', default: user === m.id }))));
  components.push(row(...(user ? [button(id('back'), 'Leaderboard', false, 1)] :
    [button(id('prev'), 'Previous', page === 0), button(id('next'), 'Next', page === pages - 1)]),
    button(id('refresh'), 'Refresh'), button(id('dismiss'), 'Dismiss')));
  if (current && panels.get(current.id) !== current) return;
  const message = await i.editReply({ embeds: [embed], components, allowedMentions: { parse: [] } });
  const messageId = message?.id || i.message?.id;
  if (messageId && !current) {
    forget(messageId);
    const timer = setTimeout(() => forget(messageId), 14 * 60000);
    timer.unref();
    panels.set(messageId, { id: messageId, i, team, days, page, user, timer });
  }
  return message;
}
