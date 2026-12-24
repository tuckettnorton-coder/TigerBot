import { SlashCommandBuilder } from 'discord.js';
import { openStats, statsOption } from '../../services/teamStatsPanel.js';

export default {
  slashOnly: true,
  data: new SlashCommandBuilder().setName('builder').setDescription('Builder activity')
    .setDMPermission(false).addSubcommand(statsOption),
  execute: interaction => openStats(interaction, 'builder'),
};
