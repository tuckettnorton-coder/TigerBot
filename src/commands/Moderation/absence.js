import { SlashCommandBuilder, MessageFlags } from 'discord.js';
import { absenceService, parseAbsenceDuration, AbsenceError } from '../../services/absenceService.js';
import { durationLabel } from '../../services/allowedRoleService.js';
import { logger } from '../../utils/logger.js';

export default {
  data: new SlashCommandBuilder()
    .setName('absence')
    .setDescription('Set or end your own staff absence')
    .setDMPermission(false)
    .addSubcommand(sub => sub.setName('set').setDescription('Set or update your absence')
      .addStringOption(option => option.setName('duration').setDescription('How long? e.g. 7 (days), 3d, 12h, 1w').setRequired(true).setMaxLength(32)))
    .addSubcommand(sub => sub.setName('remove').setDescription('End your absence and remove the absence role')),

  async execute(interaction) {
    if (!interaction.guild || !absenceService.targetGuild(interaction.guild)) {
      return interaction.reply({ content: 'This command is only available in Tiger Market.', flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const action = interaction.options.getSubcommand();
      const duration = action === 'set' ? parseAbsenceDuration(interaction.options.getString('duration', true)) : null;
      const result = await absenceService.change(interaction.guild, interaction.user.id, action, interaction.id, duration);
      if (result.pending) return interaction.editReply('Your request was saved, but the role change has not completed yet. TigerBot will retry automatically.');
      if (result.duplicate) return interaction.editReply('Your absence request has already been recorded.');
      const event = result.event;
      let reply = event.type === 'remove' ? '✅ Your absence has ended and the absence role has been removed.'
        : event.type === 'expire' ? 'Your absence has already expired.'
        : '✅ Your absence has been ' + (event.type === 'update' ? 'updated' : 'set') + ' for **' + durationLabel(event.durationMs) + '**.\n**Expires:** <t:' + Math.floor(event.expiresAt / 1000) + ':F> (<t:' + Math.floor(event.expiresAt / 1000) + ':R>)';
      if (result.logQueued) reply += '\nThe log is saved and will be retried when the log channel is available.';
      return interaction.editReply({ content: reply, allowedMentions: { parse: [] } });
    } catch (error) {
      if (!(error instanceof AbsenceError)) logger.error('Absence command failed:', error);
      return interaction.editReply(error instanceof AbsenceError ? '❌ ' + error.message : '❌ Could not complete your absence request. Please try again.');
    }
  },
};
