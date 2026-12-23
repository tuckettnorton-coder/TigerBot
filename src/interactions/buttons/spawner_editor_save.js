import { MessageFlags } from 'discord.js';
import { buildEditorPayload, getDraft, saveDraft } from '../../commands/Utility/spawnerEditor.js';

import { formatSpawnerRefreshSummary } from '../../services/spawnerTicketPriceRefresh.js';

export default {
  name: 'spawner_editor_save',

  async execute(interaction, client) {
    const draft = getDraft(interaction);
    if (!draft) {
      await interaction.reply({ content: '⚠️ Your price editor expired. Run `/spawner-update` again.', flags: MessageFlags.Ephemeral });
      return;
    }

    await interaction.deferUpdate();

    try {
      const refresh = await saveDraft(interaction, client);
      await interaction.editReply({
        content: '✅ **All 12 spawner prices have been saved and posted.**' + formatSpawnerRefreshSummary(refresh),
        embeds: [],
        components: [],
      });
    } catch (error) {
      const details = error?.message || error?.rawError?.message || 'Unknown Discord API error.';
      await interaction.editReply({
        ...buildEditorPayload(draft.prices),
        content: `⚠️ **Save failed:** ${details}\n\nYou can press Save again after fixing the Discord posting issue.`,
      }).catch(() => {});
    }
  },
};
