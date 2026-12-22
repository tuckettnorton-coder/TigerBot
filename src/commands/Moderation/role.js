import { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, ActionRowBuilder, StringSelectMenuBuilder } from 'discord.js';
import { ALLOWED_ROLE_IDS, allowedRoleService, roleSelectionSessions, parseRoleDuration, durationLabel, RoleInputError, canUseDelegatedRoleCommand } from '../../services/allowedRoleService.js';
import { logger } from '../../utils/logger.js';

const options = [
  ['give', 'Give one of the configured roles permanently'],
  ['remove', 'Remove one of the configured roles'],
  ['tempgive', 'Give a configured role for a limited time'],
  ['tempremove', 'Remove a tracked temporary role early'],
];
const labels = { give: 'Give role', remove: 'Remove role', tempgive: 'Give temporary role', tempremove: 'Remove temporary role' };

const builder = new SlashCommandBuilder()
  .setName('role')
  .setDescription('Manage only the eight approved Tiger Market roles')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles);

for (const [name, description] of options) {
  builder.addSubcommand(sub => {
    sub.setName(name).setDescription(description)
      .addUserOption(option => option.setName('user').setDescription('Select the member').setRequired(true));
    if (name === 'tempgive') {
      sub.addStringOption(option => option.setName('duration').setDescription('Duration: 30m, 2h, 7d, 1w').setRequired(true).setMaxLength(24));
    }
    return sub;
  });
}

export default {
  data: builder,
  // Respect Discord's per-command access rules, including explicit staff-role grants.
  useDiscordCommandPermissions: true,
  async execute(interaction) {
    if (!interaction.guild || !allowedRoleService.targetGuild(interaction.guild)) {
      return interaction.reply({ content: 'This command is available in Tiger Market only.', flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const actor = await allowedRoleService.fetchMember(interaction.guild, interaction.user.id);
      const delegated = interaction.isChatInputCommand?.() === true && canUseDelegatedRoleCommand(interaction.guild, actor);
      if (!actor || (actor.id !== interaction.guild.ownerId && !delegated && !actor.permissions?.has('ManageRoles'))) {
        throw new RoleInputError('You need staff access to this command or Manage Roles permission.');
      }
      const action = interaction.options.getSubcommand();
      const user = interaction.options.getUser('user', true);
      const durationMs = action === 'tempgive' ? parseRoleDuration(interaction.options.getString('duration', true)) : null;
      const available = ALLOWED_ROLE_IDS.map(id => interaction.guild.roles.cache.get(id)).filter(Boolean);
      if (!available.length) throw new RoleInputError('None of the configured roles were found in this server.');
      const token = roleSelectionSessions.create({
        guildId: interaction.guild.id, actorId: interaction.user.id, userId: user.id, action, durationMs, delegated,
      });
      const menu = new StringSelectMenuBuilder()
        .setCustomId('allowed_role_pick:' + token)
        .setPlaceholder('Select one of the approved roles')
        .setMinValues(1).setMaxValues(1)
        .addOptions(available.map(role => ({ label: role.name.slice(0, 100), value: role.id })));
      await interaction.editReply({
        content: `**${labels[action]}** — <@${user.id}>${durationMs ? `\nDuration: **${durationLabel(durationMs)}**` : ''}\nChoose the role below. This selection expires in 5 minutes.`,
        components: [new ActionRowBuilder().addComponents(menu)], allowedMentions: { parse: [] },
      });
    } catch (error) {
      logger.error('Role selection command failed:', error);
      await interaction.editReply({ content: error instanceof RoleInputError ? '❌ ' + error.message : '❌ Unable to open the role selection.', components: [] });
    }
  },
};
