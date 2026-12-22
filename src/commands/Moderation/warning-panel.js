import { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } from 'discord.js';
import { buildWarningPanel, canUseWarningPanel } from '../../utils/warningPanel.js';

export default {
  data: new SlashCommandBuilder()
    .setName('warning-panel')
    .setDescription('Open the private warning management panel')
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),
  category: 'moderation',
  useDiscordCommandPermissions: true,
  async execute(interaction, config, client) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!await canUseWarningPanel(interaction, client)) {
      return interaction.editReply({ content: '❌ You do not have permission to manage warnings.' });
    }
    return interaction.editReply(await buildWarningPanel(interaction.guild.id, interaction.user.id));
  },
};
