import { TICKET_TYPES } from '../../config/ticketTypes.js';
import { isSpawnerPriceUpdatePanel } from '../../config/spawnerPricePanel.js';
import { closeTicket, getTicketFromChannel, isStaffForTicket, requestClose, withCloseRequestLock } from '../../services/ticketService.js';
import { getCloseRequest, clearCloseRequest } from '../../services/transcriptStore.js';
import { ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';

async function safeError(interaction, message) {
  if (interaction.deferred || interaction.replied) {
    await interaction.editReply({ content: `❌ ${message}` }).catch(() => {});
  } else {
    await interaction.reply({ content: `❌ ${message}`, ephemeral: true }).catch(() => {});
  }
}

export default [
  {
    name: 'ticket_close',
    async execute(interaction) {
      try {
        const ticket = getTicketFromChannel(interaction.channel);
        if (!ticket) return safeError(interaction, 'This ticket is no longer active.');
        const staff = isStaffForTicket(interaction.member, TICKET_TYPES[ticket.typeId]);
        if (!staff) return safeError(interaction, 'Only ticket staff can request the ticket to be closed.');
        await interaction.deferReply({ ephemeral: true });
        await requestClose(interaction.channel, interaction.member);
        await interaction.editReply('✅ Close request sent and the ticket owner has been pinged.');
      } catch (error) {
        await safeError(interaction, error.message);
      }
    },
  },
  {
    name: 'ticket_close_confirm',
    async execute(interaction) {
      try {
        const ticket = getTicketFromChannel(interaction.channel);
        if (!ticket) return safeError(interaction, 'This ticket is no longer active.');
        await interaction.deferReply({ ephemeral: true });
        await withCloseRequestLock(interaction.channel.id, async () => {
          const active = await getCloseRequest(interaction.channel.id);
          if (!active || (active.messageId && active.messageId !== interaction.message.id)) {
            return interaction.editReply('This close request is no longer active.');
          }
          await interaction.editReply('📜 Saving transcript and closing ticket...');
          await closeTicket(interaction.channel, interaction.user);
        });
      } catch (error) {
        await safeError(interaction, error.message);
      }
    },
  },
  {
    name: 'ticket_close_cancel',
    async execute(interaction) {
      try {
        const ticket = getTicketFromChannel(interaction.channel);
        if (!ticket) return safeError(interaction, 'This ticket is no longer active.');
        await interaction.deferReply({ ephemeral: true });
        await withCloseRequestLock(interaction.channel.id, async () => {
          const active = await getCloseRequest(interaction.channel.id);
          if (!active || (active.messageId && active.messageId !== interaction.message.id)) {
            return interaction.editReply('This close request is no longer active.');
          }
          await clearCloseRequest(interaction.channel.id);
          if (isSpawnerPriceUpdatePanel(interaction.message)) {
            // Keep the pinned quote when the customer accepts the new price.
            await interaction.message.edit({ components: [], allowedMentions: { parse: [] } });
          } else {
            await interaction.message.edit({ content: 'Close request cancelled.', embeds: [], components: [] });
          }
          await interaction.deleteReply();
        });
      } catch (error) {
        await safeError(interaction, error.message);
      }
    },
  },
  {
    name: 'ticket_add_user',
    async execute(interaction) {
      try {
        const ticket = getTicketFromChannel(interaction.channel);
        if (!ticket) return safeError(interaction, 'This ticket is no longer active.');
        if (!isStaffForTicket(interaction.member, TICKET_TYPES[ticket.typeId])) {
          return safeError(interaction, 'Only members with a support team role for this ticket can add members.');
        }

        // The button intentionally opens a modal instead of a User Select Menu.
        // This uses the same ticket participant service as /add-ticket-user,
        // avoiding the User Select interaction path that was timing out.
        const modal = new ModalBuilder()
          .setCustomId('ticket_add_user_modal')
          .setTitle('Add User to Ticket');

        const userInput = new TextInputBuilder()
          .setCustomId('ticket_add_user_input')
          .setLabel('User ID or @mention')
          .setPlaceholder('123456789012345678 or @username')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(30);

        modal.addComponents(new ActionRowBuilder().addComponents(userInput));
        await interaction.showModal(modal);
      } catch (error) {
        await safeError(interaction, error.message);
      }
    },
  },
];
