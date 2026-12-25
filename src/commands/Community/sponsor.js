import { hasGuildBypass } from '../../utils/guildAccess.js';
import { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } from 'discord.js';
import { buildSponsorEmbed, parseSponsorAmount, sponsorService, SponsorInputError } from '../../services/sponsorService.js';
import { logger } from '../../utils/logger.js';

export default {
  useDiscordCommandPermissions: true,
  data: new SlashCommandBuilder()
    .setName('sponsor')
    .setDescription('Record cumulative giveaway sponsorships')
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand(sub => sub
      .setName('add')
      .setDescription('Add to a member’s total sponsored amount')
      .addUserOption(option => option.setName('user').setDescription('Member who sponsored').setRequired(true))
      .addStringOption(option => option.setName('amount').setDescription('Amount (25M, 1.5B, 1T, 500K)').setMaxLength(60).setRequired(true)))
    .addSubcommand(sub => sub
      .setName('remove')
      .setDescription('Remove from a member’s total sponsored amount')
      .addUserOption(option => option.setName('user').setDescription('Member whose sponsorship is adjusted').setRequired(true))
      .addStringOption(option => option.setName('amount').setDescription('Amount to deduct (25M, 1.5B, 1T, 500K)').setMaxLength(60).setRequired(true)))
    .addSubcommand(sub => sub
      .setName('reset')
      .setDescription('Administrators and owner: reset all sponsor balances and roles')
      .addStringOption(option => option.setName('confirm').setDescription('Type RESET ALL SPONSORS to confirm').setRequired(true))),

  async execute(interaction) {
    const delegated = !interaction._isPrefixCommand && interaction.isChatInputCommand?.() === true &&
      interaction.commandName === 'sponsor' && ['add', 'remove'].includes(interaction.options.getSubcommand());
    if (!interaction.guild || (!delegated && !hasGuildBypass(interaction))) {
      return interaction.reply({ content: 'Only server administrators can modify sponsorship balances.', flags: MessageFlags.Ephemeral });
    }
    if (!sponsorService.isTargetGuild(interaction.guild)) {
      return interaction.reply({ content: 'Sponsorship commands are available in Tiger Market only.', flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const type = interaction.options.getSubcommand();
      if (type === 'reset') {
        const result = await sponsorService.resetAll(interaction.guild, {
          id: interaction.id, actorId: interaction.user.id, confirmation: interaction.options.getString('confirm', true),
        });
        return interaction.editReply({
          content: result.logSent ? '✅ Sponsor balances reset and logged.' : '✅ Sponsor balances reset. Log delivery is queued for retry.',
          embeds: [buildSponsorEmbed(result, sponsorService.progressEmojis)], allowedMentions: { parse: [] },
        });
      }
      const target = interaction.options.getUser('user', true);
      if (target.bot) throw new SponsorInputError('Sponsorships can only be recorded for members, not bots.');
      const amount = parseSponsorAmount(interaction.options.getString('amount', true));
      const result = await sponsorService.change(interaction.guild, {
        id: interaction.id, type, userId: target.id, actorId: interaction.user.id, amount,
        sponsorName: interaction.options.getMember('user')?.displayName || target.globalName || target.username,
      });
      await interaction.editReply({
        content: result.logSent ? '✅ Sponsorship recorded and logged.' : '✅ Sponsorship recorded. Log delivery is queued for retry.',
        embeds: [buildSponsorEmbed(result, sponsorService.progressEmojis)], allowedMentions: { parse: [] },
      });
    } catch (error) {
      logger.error('Sponsor command failed:', error);
      await interaction.editReply({ content: error instanceof SponsorInputError ? '❌ ' + error.message :
        '❌ Could not confirm this sponsorship change. Check the sponsor log before trying again.' });
    }
  },
};
