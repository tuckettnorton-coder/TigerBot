import {
  warningDeleteSpecificHandler,
  warningClearAllHandler
} from '../../../handlers/warningHandlers.js';
import { PRIVATE_MODERATION_REPLY } from '../../../utils/moderationConfirmation.js';

const warningDismiss = {
  name: 'warning_dismiss',
  async execute(interaction) {
    if (interaction.customId.split(':')[1] !== interaction.user.id) {
      return interaction.reply({ content: 'Only the person who opened this view can dismiss it.', ...PRIVATE_MODERATION_REPLY });
    }
    await interaction.deferUpdate();
    await interaction.deleteReply();
  }
};

export default [
  warningDismiss,
  warningDeleteSpecificHandler,
  warningClearAllHandler
];