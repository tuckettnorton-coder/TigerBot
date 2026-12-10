import { MessageFlags } from 'discord.js';
import { TICKET_TYPES } from '../../config/ticketTypes.js';
import { createTicketChannel, logTicket } from '../../services/ticketService.js';
import { getGuildGiveaways, saveGiveaway } from '../../utils/giveaways.js';
import { autoClaimError } from '../../services/autoGiveawayClaims.js';
import { Mutex } from '../../utils/mutex.js';
import { logger } from '../../utils/logger.js';

export default {
  name: 'auto_giveaway_claim_submit',
  async execute(interaction, client, [messageId, winnerId, round]) {
    if (!interaction.inGuild() || interaction.user.id !== winnerId) {
      return interaction.reply({ content: '❌ Only the giveaway winner can submit this claim.', flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    // Serialize a user's automatic claims and use the same giveaway lock as
    // the scheduler, entry handler, and reroll paths. Recheck at submission.
    return Mutex.runExclusive(`auto-giveaway-ticket:${interaction.guildId}:${winnerId}`, () =>
      Mutex.runExclusive(`giveaway:${messageId}`, async () => {
        const giveaways = await getGuildGiveaways(client, interaction.guildId);
        const giveaway = giveaways.find(g => String(g.messageId) === messageId);
        const error = autoClaimError(giveaway, interaction.user.id, winnerId, round);
        if (error) return interaction.editReply(error);

        const answers = {
          hosted_by: 'Auto Giveaway Bot',
          win_amount: String(giveaway.prize || 'Mystery Prize'),
          win_ss: interaction.fields.getTextInputValue('win_ss').trim(),
          ign: interaction.fields.getTextInputValue('ign').trim(),
        };
        if (!answers.win_ss || !answers.ign) return interaction.editReply('❌ Please complete both fields and click Claim again.');

        const typeId = 'claim_giveaway';
        const result = await createTicketChannel({ guild: interaction.guild, user: interaction.user, typeId, answers });
        if (result.existing) return interaction.editReply(`You already have an open giveaway ticket: ${result.existing}. Close it before claiming another giveaway.`);

        giveaway.autoClaimTickets = { ...giveaway.autoClaimTickets, [winnerId]: result.channel.id };
        await saveGiveaway(client, interaction.guildId, giveaway);
        const displayName = interaction.member?.displayName || interaction.user.globalName || interaction.user.username;
        try {
          await logTicket(interaction.guild, `🎫 **Ticket opened** • ${TICKET_TYPES[typeId].label} • ${displayName} • ${result.channel}`);
        } catch (error) {
          logger.warn('Automatic giveaway ticket opened, but logging failed:', error);
        }
        return interaction.editReply(`✅ Giveaway claimed! Ticket created: ${result.channel}`);
      })
    );
  },
};
