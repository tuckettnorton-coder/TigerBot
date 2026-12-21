import { AttachmentBuilder, MessageFlags } from 'discord.js';
import { getTranscript, getTranscriptForMessage } from '../../services/transcriptStore.js';
import { canAccessTranscript } from '../../services/transcriptArchive.js';

export default {
  name: 'download_transcript',
  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      if (interaction.message.author?.id !== interaction.client.user?.id) {
        return interaction.editReply('This is not a valid TigerBot transcript message.');
      }

      const prefix = 'download_transcript:';
      const token = interaction.customId.startsWith(prefix) ? interaction.customId.slice(prefix.length) : null;
      const transcript = token
        ? await getTranscript(token)
        : await getTranscriptForMessage(interaction.message.id);

      if (!transcript) {
        return interaction.editReply('No saved copy of this transcript was found. Older tickets closed before the storage update may not have been permanently archived.');
      }

      if (transcript.scope && !canAccessTranscript(transcript, {
        guildId: interaction.guildId,
        channelId: interaction.channelId,
        userId: interaction.user.id,
      })) {
        return interaction.editReply('You do not have access to this ticket transcript.');
      }
      // New token-based downloads must always have an access scope. Legacy
      // message-ID mappings are still supported for previously saved tickets.
      if (token && !transcript.scope) {
        return interaction.editReply('This transcript cannot be verified for this message.');
      }

      return await interaction.editReply({
        content: '📄 Here is your transcript file.',
        files: [new AttachmentBuilder(transcript.buffer, { name: transcript.fileName })],
      });
    } catch (error) {
      console.error(`Could not download transcript for message ${interaction.message.id}: ${error.message}`);
      await interaction.editReply('The transcript could not be downloaded right now. Please try again later or notify staff about the storage error.').catch(() => {});
    }
  },
};
