import { MessageFlags } from 'discord.js';
import { ABSENCE_LOG_CHANNEL_ID, absenceService, AbsenceError } from '../../services/absenceService.js';
import { logger } from '../../utils/logger.js';

export default {
  name: 'absence_review',
  async execute(interaction, client, args) {
    if (!interaction.guild || interaction.channelId !== ABSENCE_LOG_CHANNEL_ID) {
      return interaction.reply({ content: 'This absence request is not in the absence log channel.', flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const [decision, requestId] = args;
      const result = await absenceService.review(interaction.guild, interaction.user.id, requestId, interaction.message.id, decision);
      if (result.pending) return interaction.editReply('Approval saved. The absence role could not yet be assigned; TigerBot will retry.');
      return interaction.editReply(result.denied ? '✅ Absence request denied.' : '✅ Absence accepted. The absence role and expiry have been recorded.');
    } catch (error) {
      if (!(error instanceof AbsenceError)) logger.error('Absence review failed:', error);
      return interaction.editReply(error instanceof AbsenceError ? '❌ ' + error.message : '❌ Unable to process the absence review. Please try again.');
    }
  },
};
