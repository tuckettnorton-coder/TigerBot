import { MessageFlags } from 'discord.js';
import { BAN_REQUEST_CHANNEL_ID, banRequestService, BanRequestError } from '../../services/moderation/banRequestService.js';
import { logger } from '../../utils/logger.js';

export default {
  name: 'ban_request_decision',
  async execute(interaction, _client, args) {
    const [decision, requestId, messageId] = args;
    if (!interaction.guild || interaction.channelId !== BAN_REQUEST_CHANNEL_ID ||
        !messageId || interaction.message?.id !== messageId) {
      return interaction.reply({ content: 'This ban request is invalid or not in the review channel.', flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const result = await banRequestService.review(interaction.guild, interaction.user.id, requestId,
        messageId, decision, interaction.fields.getTextInputValue('reason'));
      if (result.processing) {
        return interaction.editReply('The approval was saved, but the ban outcome could not yet be fully confirmed. TigerBot will reconcile it without blindly re-banning.');
      }
      const outcome = result.approved ? '✅ Ban request approved. The user has been banned.' : '✅ Ban request denied. No ban was applied by this request.';
      return interaction.editReply({ content: outcome + (result.queued ? '\nThe decision is saved; TigerBot will retry delivering the logs.' : ''), allowedMentions: { parse: [] } });
    } catch (error) {
      if (!(error instanceof BanRequestError)) logger.error('Ban request review failed:', error);
      return interaction.editReply({ content: '❌ ' + (error instanceof BanRequestError ? error.message : error.userMessage || 'Could not complete the ban request review. Check permissions and try again.'), allowedMentions: { parse: [] } });
    }
  },
};
