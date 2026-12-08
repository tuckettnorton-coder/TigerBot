import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { postBotServicesPanel } from '../../commands/Utility/bot-services-update.js';

export default {
  name: 'bot_services_update_modal',
  async execute(interaction, client) {
    if (!interaction.guildId || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({ content: '❌ Manage Server permission is required.', flags: MessageFlags.Ephemeral });
    }
    const content = interaction.fields.getTextInputValue('pricing').trim();
    if (!content || content.length > 1900) {
      return interaction.reply({ content: '❌ Pricing must contain 1–1900 characters.', flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const posted = await postBotServicesPanel(client || interaction.client, interaction.guildId, content);
      await interaction.editReply({ content: '✅ Bot services pricing and ticket dropdown updated in <#' + posted.channel.id + '>. The old panel was replaced.' });
    } catch (error) {
      await interaction.editReply({ content: '❌ Failed to update bot services: ' + error.message });
    }
  },
};
