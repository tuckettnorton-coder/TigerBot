import { hasGuildBypass } from '../../utils/guildAccess.js';
import { MessageFlags } from 'discord.js';
import { allowedRoleService, roleSelectionSessions, buildRoleLogEmbed, RoleInputError } from '../../services/allowedRoleService.js';
import { isCommandEnabled } from '../../services/commandAccessService.js';
import { logger } from '../../utils/logger.js';

export default {
  name: 'allowed_role_pick',
  async execute(interaction, client, args) {
    let session;
    try {
      session = roleSelectionSessions.take(args?.[0], interaction.user.id, interaction.guildId);
    } catch (error) {
      return interaction.reply({ content: '❌ ' + error.message, flags: MessageFlags.Ephemeral });
    }
    await interaction.deferUpdate();
    try {
      if (!hasGuildBypass(interaction) && !await isCommandEnabled(client, interaction.guildId, 'role ' + session.action, 'Moderation')) {
        throw new RoleInputError('This role command has been disabled.');
      }
      const result = await allowedRoleService.change(interaction.guild, {
        id: interaction.id, actorId: session.actorId, userId: session.userId, action: session.action,
        roleId: interaction.values?.[0], durationMs: session.durationMs, delegated: session.delegated === true,
      });
      if (result.pending) {
        return interaction.editReply({ content: '⏳ The role change is pending. TigerBot will retry if still authorized.', embeds: [], components: [] });
      }
      if (result.alreadyRecorded) {
        return interaction.editReply({ content: '✅ This role change has already been recorded.', embeds: [], components: [] });
      }
      await interaction.editReply({
        content: result.logSkipped ? '✅ Role updated.' : result.logQueued ? '✅ Role updated. The log will retry.' : '✅ Role updated and logged.',
        embeds: [buildRoleLogEmbed(result.event)], components: [], allowedMentions: { parse: [] },
      });
    } catch (error) {
      logger.error('Role selection failed:', error);
      await interaction.editReply({ content: error instanceof RoleInputError ? '❌ ' + error.message : '❌ Could not confirm the role change. Check the logs before retrying.', embeds: [], components: [] });
    }
  },
};
