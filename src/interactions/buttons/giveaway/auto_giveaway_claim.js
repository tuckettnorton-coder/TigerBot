import { ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags } from 'discord.js';
import { TICKET_TYPES } from '../../../config/ticketTypes.js';
import { getGuildGiveaways } from '../../../utils/giveaways.js';
import { autoClaimError } from '../../../services/autoGiveawayClaims.js';

export default {
  name: 'auto_giveaway_claim',
  async execute(interaction, client, [winnerId, round]) {
    const deny = content => interaction.reply({ content, flags: MessageFlags.Ephemeral });
    if (!interaction.inGuild() || !interaction.message) return deny('This claim must be opened from the giveaway.');
    if (interaction.user.id !== winnerId) return deny('❌ Only the winner assigned to this button can claim this giveaway.');
    const giveaways = await getGuildGiveaways(client, interaction.guildId);
    const giveaway = giveaways.find(g => String(g.messageId) === interaction.message.id);
    const error = autoClaimError(giveaway, interaction.user.id, winnerId, round);
    if (error) return deny(error);

    const ticket = TICKET_TYPES.claim_giveaway;
    const modal = new ModalBuilder()
      .setCustomId(`auto_giveaway_claim_submit:${giveaway.messageId}:${winnerId}:${round}`)
      .setTitle(ticket.label);
    for (const field of ticket.form.filter(f => ['win_ss', 'ign'].includes(f.id))) {
      const input = new TextInputBuilder()
        .setCustomId(field.id)
        .setLabel(field.label.slice(0, 45))
        .setStyle(field.style === 'paragraph' ? TextInputStyle.Paragraph : TextInputStyle.Short)
        .setRequired(field.required !== false);
      if (field.placeholder) input.setPlaceholder(field.placeholder.slice(0, 100));
      modal.addComponents(new ActionRowBuilder().addComponents(input));
    }
    return interaction.showModal(modal);
  },
};
