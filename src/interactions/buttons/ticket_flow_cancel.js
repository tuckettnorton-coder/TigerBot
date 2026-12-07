import { cancelTicketFlow } from '../../utils/ticketEphemeral.js';
import { clearBuildingDraft, getBuildingDraft, BUILDING_SESSION_EXPIRED } from '../../utils/buildingDrafts.js';
import { clearShulkerDraft } from '../../utils/shulkerDrafts.js';

export default {
  name: 'ticket_flow_cancel',
  async execute(interaction, client, args) {
    if (args?.[0] === 'building') {
      const sessionId = args[1];
      const draft = getBuildingDraft(interaction.guildId, interaction.user.id, sessionId);
      if (!draft) return interaction.reply({ content: BUILDING_SESSION_EXPIRED, ephemeral: true });
      if (draft.completing) return interaction.reply({ content: 'Your building ticket is being created.', ephemeral: true });
      clearBuildingDraft(interaction.guildId, interaction.user.id, sessionId);
      return interaction.update({ content: 'Building ticket canceled. Start a new ticket whenever you are ready.', components: [] });
    }
    await interaction.deferUpdate().catch(() => {});
    clearShulkerDraft(interaction.guildId, interaction.user.id);
    await cancelTicketFlow(interaction.user.id);
  },
};
