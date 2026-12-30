import { hasGuildBypass } from './guildAccess.js';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, PermissionFlagsBits, UserSelectMenuBuilder } from 'discord.js';
import { WarningService } from '../services/moderation/warningService.js';
import { getGuildConfig } from '../services/config/guildConfig.js';
import { memberHasModerationCommandAccess } from './permissionGuard.js';
import { canUsePunishmentCommand } from './punishmentAccess.js';

export function warningDismissButton(openerId) {
  return new ButtonBuilder()
    .setCustomId(`warning_dismiss:${openerId}`)
    .setLabel('Dismiss')
    .setStyle(ButtonStyle.Secondary);
}

export async function canUseWarningPanel(interaction, client, openerId = interaction.user.id) {
  if (hasGuildBypass(interaction)) return true;
  if (!interaction.guild || interaction.user.id !== openerId) return false;
  const config = await getGuildConfig(client, interaction.guild.id);
  return canUsePunishmentCommand(interaction,
    memberHasModerationCommandAccess(interaction.member, config, PermissionFlagsBits.ModerateMembers),
    { allowComponents: true });
}

export async function buildWarningPanel(guildId, openerId, targetId = null) {
  const embed = new EmbedBuilder().setTitle('⚠️ Warning Management').setColor(0xfee75c);
  if (targetId) {
    const warnings = await WarningService.getWarnings(guildId, targetId);
    embed.setDescription(`**Member:** <@${targetId}>\n**Active warnings:** ${warnings.length}\n\nUse ` + '`/warn`' + ` to manually issue a warning.`);
    for (const [index, warning] of warnings.slice(0, 10).entries()) {
      const timestamp = Number(warning.timestamp);
      embed.addFields({
        name: `Warning #${index + 1}`,
        value: `${String(warning.reason || 'No reason provided').slice(0, 300)}\n**Moderator:** <@${warning.moderatorId}>${Number.isFinite(timestamp) ? '\n<t:' + Math.floor(timestamp / 1000) + ':F>' : ''}`,
      });
    }
    if (warnings.length > 10) embed.setFooter({ text: 'Showing 10 warnings. Use /warnings to view more.' });
  } else {
    const warnings = await WarningService.getGuildWarnings(guildId, { limit: Infinity });
    embed.setDescription('Automatic warning records and DMs are disabled. Only /warn creates a new warning. Select a member to view active warnings.');
    embed.addFields({ name: 'Active warnings', value: String(warnings.length), inline: true }, { name: 'Members with warnings', value: String(new Set(warnings.map(w => w.userId)).size), inline: true });
  }
  const select = new ActionRowBuilder().addComponents(new UserSelectMenuBuilder()
    .setCustomId(`warning_panel_member:${openerId}`)
    .setPlaceholder('Select a member to view warnings')
    .setMinValues(1).setMaxValues(1));
  const buttons = new ActionRowBuilder().addComponents(new ButtonBuilder()
    .setCustomId(`warning_panel_refresh:${openerId}${targetId ? ':' + targetId : ''}`)
    .setLabel('Refresh').setStyle(ButtonStyle.Secondary));
  if (targetId) {
    buttons.addComponents(new ButtonBuilder().setCustomId(`warning_panel_refresh:${openerId}`).setLabel('Overview').setStyle(ButtonStyle.Secondary));
    // Reuse the existing warning-management flows, which require individual confirmation.
    buttons.addComponents(
      new ButtonBuilder().setCustomId(`warning_delete_specific:${targetId}:${openerId}`).setLabel('Delete Specific Warning').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`warning_clear_all:${targetId}:${openerId}`).setLabel('Clear Member Warnings').setStyle(ButtonStyle.Danger),
    );
  }
  buttons.addComponents(warningDismissButton(openerId));
  return { embeds: [embed], components: [select, buttons], allowedMentions: { parse: [] } };
}
