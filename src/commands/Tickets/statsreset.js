import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { requestReset } from '../../services/teamStatsPanel.js';

export default {
  slashOnly: true,
  data: new SlashCommandBuilder()
    .setName('statsreset')
    .setDescription('Reset scores and activity for a team or one team member')
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addStringOption(o => o.setName('team').setDescription('Which leaderboard to reset').setRequired(true)
      .addChoices({ name: 'Staff', value: 'staff' }, { name: 'Builder', value: 'builder' }))
    .addUserOption(o => o.setName('user').setDescription('Choose one member or leave blank for the whole team')),
  execute: requestReset,
};
