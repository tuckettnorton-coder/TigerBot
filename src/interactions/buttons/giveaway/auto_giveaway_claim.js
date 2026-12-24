import { ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags } from 'discord.js';
import { TICKET_TYPES } from '../../../config/ticketTypes.js';
import { getGuildGiveaways } from '../../../utils/giveaways.js';
import { autoClaimDenial } from '../../../services/giveawayClaimTimes.js';

export default {
  name: 'auto_giveaway_claim',
  async execute(interaction, client, args) {
    // New announcement buttons carry the original giveaway message ID.
    // Keep already-posted legacy panel buttons valid until their claim expires.
    const [messageId, winnerId, round] = args.length === 2
      ? [interaction.message?.id, ...args]
      : args;
    const deny = content => interaction.reply({ content, flags: MessageFlags.Ephemeral });
    if (!interaction.inGuild() || !interaction.message || !messageId) return deny('This claim must be opened from the giveaway.');
    if (interaction.user.id !== winnerId) return deny('❌ Only the winner assigned to this button can claim this giveaway.');
    const giveaways = await getGuildGiveaways(client, interaction.guildId);
    const giveaway = giveaways.find(g => String(g.messageId) === messageId && String(g.channelId) === interaction.channelId);
    const error = await autoClaimDenial(client, interaction, giveaway, winnerId, round);
    if (error) return interaction.reply({ ...error, flags: MessageFlags.Ephemeral });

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
