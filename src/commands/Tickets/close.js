import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { TICKET_TYPES } from '../../config/ticketTypes.js';
import { closeTicket, getTicketFromChannel, isStaffForTicket, withCloseRequestLock } from '../../services/ticketService.js';

function authorizeClose(channel, member) {
  const ticket = getTicketFromChannel(channel);
  const definition = ticket && TICKET_TYPES[ticket.typeId];
  if (!definition) throw new Error('This channel is not a managed ticket.');
  if (!isStaffForTicket(member, definition)) {
    throw new Error('Only the ticket staff team can close this ticket directly.');
  }
}

export default {
  data: new SlashCommandBuilder()
    .setName('close')
    .setDescription('Close the current ticket immediately with a reason')
    .setDMPermission(false)
    .addStringOption((option) => option
      .setName('reason')
      .setDescription('Why this ticket is being closed')
      .setRequired(true)
      .setMinLength(1)
      .setMaxLength(1024)),

  async execute(interaction) {
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const reason = interaction.options.getString('reason', true).trim();
      if (!reason || reason.length > 1024) {
        throw new Error('Please provide a close reason between 1 and 1024 characters.');
      }

      authorizeClose(interaction.channel, interaction.member);

      // Share the close-request lock to prevent duplicate transcripts or
      // competing closures from /close, confirmation buttons and timers.
      await withCloseRequestLock(interaction.channel.id, async () => {
        let channel;
        try {
          channel = await interaction.guild.channels.fetch(interaction.channel.id, { force: true });
        } catch (error) {
          if (Number(error?.code) === 10003) throw new Error('This ticket is already closed.');
          throw error;
        }
        if (!channel) throw new Error('This ticket is already closed.');
        authorizeClose(channel, interaction.member);
        await closeTicket(channel, interaction.member, reason);
      });

      // The ticket channel has been deleted, so the ephemeral webhook
      // response is best effort and must not make a successful close fail.
      await interaction.editReply('✅ Ticket closed.').catch(() => {});
    } catch (error) {
      const content = `❌ ${error?.message || 'Unable to close this ticket.'}`;
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ content, allowedMentions: { parse: [] } }).catch(() => {});
      } else {
        await interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } }).catch(() => {});
      }
    }
  },
};
