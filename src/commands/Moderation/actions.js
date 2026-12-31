import { addHistoryOptions, historyTarget, HISTORY_INPUT_ERROR } from '../../services/historyTarget.js';
import { MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { memberActions } from '../../services/memberActions.js';
import { openActionView } from '../../services/actionView.js';

export default {
  slashOnly: true,
  category: 'moderation',
  useDiscordCommandPermissions: true,
  data: addHistoryOptions(new SlashCommandBuilder()
    .setName('actions')
    .setDescription('Review moderation history and download ticket transcripts privately')
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers), 'user'),

  async execute(interaction, config, client) {
    if (!interaction.guildId || !interaction.isChatInputCommand?.() || interaction._isPrefixCommand) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const user = historyTarget(interaction, 'user');
    if (!user) return interaction.editReply(HISTORY_INPUT_ERROR);
    const rows = await memberActions(client.db, interaction.guildId, user.id);
    await interaction.editReply(openActionView(interaction, user, rows));
  },
};
