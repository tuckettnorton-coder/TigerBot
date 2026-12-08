import ticketSelect from './ticket_select.js';

// Separate public dropdown, shared ticket creation and lifecycle.
export default {
  name: 'bot_ticket_select',
  async execute(interaction) {
    if (!['bot_support', 'custom_bot'].includes(interaction.values?.[0]) || interaction.channelId !== '1579924328554823790') {
      return interaction.reply({ content: 'That bot service is unavailable.', ephemeral: true });
    }
    return ticketSelect.execute(interaction);
  },
};
