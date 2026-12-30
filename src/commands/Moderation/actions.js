import { MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { memberActions } from '../../services/memberActions.js';
import { openActionView } from '../../services/actionView.js';

export default {
  slashOnly: true,
  category: 'moderation',
  useDiscordCommandPermissions: true,
  data: new SlashCommandBuilder()
    .setName('actions')
    .setDescription('Privately review a user’s moderation and ticket history')
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption(option => option.setName('user').setDescription('User to review').setRequired(true)),

  async execute(interaction, config, client) {
    if (!interaction.guildId || !interaction.isChatInputCommand?.() || interaction._isPrefixCommand) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const user = interaction.options.getUser('user', true);
    const rows = await memberActions(client.db, interaction.guildId, user.id);
    await interaction.editReply(openActionView(interaction, user, rows));
  },
};
