import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { publicStaffPanel } from '../Community/modules/tigerApplications.js';

import { openStats, statsOption } from '../../services/teamStatsPanel.js';

export default {
  slashOnly: true,
  data: new SlashCommandBuilder()
    .setName('staff')
    .setDescription('Staff activity and applications')
    .addSubcommand(statsOption)
    .setDMPermission(false)
    .addSubcommandGroup((group) => group
      .setName('panel')
      .setDescription('Staff application panel')
      .addSubcommand((sub) => sub
        .setName('post')
        .setDescription('Post the combined Helper and Builder/Digger application panel'))),

  async execute(interaction) {
    if (interaction.options.getSubcommand() === 'stats') return openStats(interaction, 'staff');
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({ content: 'You need Manage Server to post the staff application panel.', ephemeral: true });
    }

    await interaction.deferReply({ ephemeral: true });
    try {
      await interaction.channel.send(publicStaffPanel());
      await interaction.editReply('✅ Staff application panel posted. Members can choose Helper or Builder/Digger.');
    } catch (error) {
      await interaction.editReply('❌ I could not post the staff application panel: ' + error.message).catch(() => {});
    }
  },
};
