import { SlashCommandBuilder, MessageFlags } from 'discord.js';
import { banRequestService, BanRequestError } from '../../services/moderation/banRequestService.js';
import { logger } from '../../utils/logger.js';

export default {
  data: new SlashCommandBuilder()
    .setName('banrequest')
    .setDescription('Submit a ban request with supporting proof for moderator review')
    .setDMPermission(false)
    .addUserOption(option => option.setName('user').setDescription('The user you are requesting to ban').setRequired(true))
    .addStringOption(option => option.setName('reason').setDescription('Reason for requesting a ban').setRequired(true).setMaxLength(1024))
    .addAttachmentOption(option => option.setName('proof').setDescription('Upload evidence (up to 8 MB)').setRequired(true)),
  category: 'moderation',
  slashOnly: true,
  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const result = await banRequestService.submit(interaction.guild, interaction.user.id, interaction.id,
        interaction.options.getUser('user', true).id,
        interaction.options.getString('reason', true),
        interaction.options.getAttachment('proof', true));
      return interaction.editReply({ content: result.queued
        ? '✅ Your ban request was saved. TigerBot will retry posting it to the review channel.'
        : '✅ Ban request submitted for moderator review. No ban has been applied.', allowedMentions: { parse: [] } });
    } catch (error) {
      if (!(error instanceof BanRequestError)) logger.error('Ban request submission failed:', error);
      return interaction.editReply({ content: '❌ ' + (error instanceof BanRequestError ? error.message : 'Could not submit the ban request. Please try again.'), allowedMentions: { parse: [] } });
    }
  },
};
