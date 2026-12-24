import { SlashCommandBuilder } from 'discord.js';
import { openStats } from '../../services/teamStatsPanel.js';

export default {
  slashOnly: true,
  data: new SlashCommandBuilder().setName('builderstats').setDescription('View builder rankings and individual activity privately')
    .setDMPermission(false),
  execute: interaction => openStats(interaction, 'builder'),
};
