import { hasGuildBypass } from '../../utils/guildAccess.js';
import { MessageFlags } from 'discord.js';
import { buildWarningPanel, canUseWarningPanel } from '../../utils/warningPanel.js';

export default {
  name: 'warning_panel_refresh',
  async execute(interaction, client, args) {
    const [openerId, targetId] = args || [];
    if (!openerId || (!hasGuildBypass(interaction) && interaction.user.id !== openerId)) {
      return interaction.reply({ content: '❌ This warning panel belongs to another moderator.', flags: MessageFlags.Ephemeral });
    }
    await interaction.deferUpdate();
    if (!await canUseWarningPanel(interaction, client, openerId)) {
      return interaction.editReply({ content: '❌ You no longer have permission to manage warnings.', embeds: [], components: [] });
    }
    return interaction.editReply(await buildWarningPanel(interaction.guild.id, openerId, targetId));
  },
};
