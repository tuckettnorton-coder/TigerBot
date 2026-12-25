import { hasGuildBypass } from '../../utils/guildAccess.js';
import { MessageFlags } from 'discord.js';
import { buildWarningPanel, canUseWarningPanel } from '../../utils/warningPanel.js';

export default {
  name: 'warning_panel_member',
  async execute(interaction, client, args) {
    const openerId = args?.[0];
    if (!openerId || (!hasGuildBypass(interaction) && interaction.user.id !== openerId)) {
      return interaction.reply({ content: '❌ This warning panel belongs to another moderator.', flags: MessageFlags.Ephemeral });
    }
    await interaction.deferUpdate();
    if (!await canUseWarningPanel(interaction, client, openerId)) {
      return interaction.editReply({ content: '❌ You no longer have permission to manage warnings.', embeds: [], components: [] });
    }
    const targetId = interaction.values?.[0];
    if (!targetId) return interaction.followUp({ content: '❌ Select a member first.', flags: MessageFlags.Ephemeral });
    return interaction.editReply(await buildWarningPanel(interaction.guild.id, openerId, targetId));
  },
};
