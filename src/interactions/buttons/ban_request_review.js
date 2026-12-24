import { ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags } from 'discord.js';
import { BAN_REQUEST_CHANNEL_ID, canReviewBanRequest } from '../../services/moderation/banRequestService.js';

export default {
  name: 'ban_request_review',
  async execute(interaction, _client, args) {
    const [decision, requestId] = args;
    const messageId = interaction.message?.id;
    if (!interaction.guild || interaction.channelId !== BAN_REQUEST_CHANNEL_ID ||
        !canReviewBanRequest(interaction.member, interaction.guild)) {
      return interaction.reply({ content: '❌ Only the authorized moderation roles or administrators may review ban requests.', flags: MessageFlags.Ephemeral });
    }
    if (!['approve', 'deny'].includes(decision) || !/^\d{17,20}$/.test(requestId) || !/^\d{17,20}$/.test(messageId)) {
      return interaction.reply({ content: 'This ban request is invalid.', flags: MessageFlags.Ephemeral });
    }
    const input = new TextInputBuilder().setCustomId('reason')
      .setLabel(decision === 'approve' ? 'Reason for approving' : 'Reason for denying')
      .setStyle(TextInputStyle.Paragraph).setRequired(true).setMinLength(1).setMaxLength(1024);
    return interaction.showModal(new ModalBuilder()
      .setCustomId('ban_request_decision:' + decision + ':' + requestId + ':' + messageId)
      .setTitle(decision === 'approve' ? 'Approve Ban Request' : 'Deny Ban Request')
      .addComponents(new ActionRowBuilder().addComponents(input)));
  },
};
