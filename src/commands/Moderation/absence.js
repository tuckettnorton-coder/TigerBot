import { SlashCommandBuilder, MessageFlags } from 'discord.js';
import { absenceService, parseAbsenceDuration, AbsenceError } from '../../services/absenceService.js';
import { logger } from '../../utils/logger.js';

export default {
  data: new SlashCommandBuilder()
    .setName('absence')
    .setDescription('Request or end your own staff absence')
    .setDMPermission(false)
    .addSubcommand(sub => sub.setName('request').setDescription('Request an absence for administrator approval')
      .addStringOption(option => option.setName('duration').setDescription('How long? e.g. 7 (days), 3d, 12h, 1w').setRequired(true).setMaxLength(32))
      .addStringOption(option => option.setName('reason').setDescription('Why are you requesting absence?').setRequired(true).setMaxLength(1024)))
    .addSubcommand(sub => sub.setName('remove').setDescription('End your absence or cancel a pending request')),

  async execute(interaction) {
    if (!interaction.guild || !absenceService.targetGuild(interaction.guild)) {
      return interaction.reply({ content: 'This command is only available in Tiger Market.', flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const action = interaction.options.getSubcommand();
      if (action === 'request') {
        const duration = parseAbsenceDuration(interaction.options.getString('duration', true));
        const reason = interaction.options.getString('reason', true);
        const result = await absenceService.request(interaction.guild, interaction.user.id, interaction.id, duration, reason);
        return interaction.editReply(result.queued
          ? 'Your absence request has been saved. TigerBot will retry posting it in the absence log channel.'
          : '✅ Your absence request has been submitted. An administrator must approve it before your absence starts.');
      }
      if (action !== 'remove') return interaction.editReply('Use /absence request to request an absence.');
      const result = await absenceService.change(interaction.guild, interaction.user.id, 'remove', interaction.id);
      if (result.cancelled) return interaction.editReply('✅ Your pending absence request was cancelled.');
      if (result.pending) return interaction.editReply('Your request was saved, but the role change has not completed yet. TigerBot will retry automatically.');
      if (result.duplicate) return interaction.editReply('Your absence request has already been recorded.');
      let reply = '✅ Your absence has ended and the absence role has been removed.';
      if (result.logQueued) reply += '\nThe log is saved and will be retried when the log channel is available.';
      return interaction.editReply({ content: reply, allowedMentions: { parse: [] } });
    } catch (error) {
      if (!(error instanceof AbsenceError)) logger.error('Absence command failed:', error);
      return interaction.editReply(error instanceof AbsenceError ? '❌ ' + error.message : '❌ Could not complete your absence request. Please try again.');
    }
  },
};

