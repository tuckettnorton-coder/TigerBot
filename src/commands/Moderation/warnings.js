import { addHistoryOptions, historyTarget, HISTORY_INPUT_ERROR } from '../../services/historyTarget.js';
import { getColor } from '../../config/bot.js';
import { SlashCommandBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { createEmbed } from '../../utils/embeds.js';
import { logEvent } from '../../utils/moderation.js';
import { logger } from '../../utils/logger.js';
import { WarningService } from '../../services/moderation/warningService.js';
import { ModerationService } from '../../services/moderation/moderationService.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { PRIVATE_MODERATION_REPLY } from '../../utils/moderationConfirmation.js';
import { warningDismissButton } from '../../utils/warningPanel.js';

async function showWarnings(interaction, embed, row = new ActionRowBuilder()) {
    const payload = { embeds: [embed], allowedMentions: { parse: [] } };
    // Prefix commands and previously public acknowledgements cannot be made ephemeral.
    if (interaction._isPrefixCommand || interaction.ephemeral !== true) {
        await interaction.user.send(payload);
        return;
    }
    row.addComponents(warningDismissButton(interaction.user.id));
    await interaction.editReply({ ...payload, components: [row] });
}

export default {
    data: addHistoryOptions(new SlashCommandBuilder()
        .setName("warnings")
        .setDescription("View all warnings for a user")
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers), 'target'),
    category: "moderation",
    useDiscordCommandPermissions: true,

    async execute(interaction, config, client) {
        ModerationService.assertDelegatedPunishmentCommandAccess(interaction, config, PermissionFlagsBits.ModerateMembers);
        const deferSuccess = await InteractionHelper.safeDefer(interaction, PRIVATE_MODERATION_REPLY);
        if (!deferSuccess) {
            logger.warn(`Warnings interaction defer failed`, {
                userId: interaction.user.id,
                guildId: interaction.guildId,
                commandName: 'warnings',
            });
            return;
        }

        const target = historyTarget(interaction, 'target');
        if (!target) return interaction.editReply({ content: HISTORY_INPUT_ERROR });
        const label = target.tag || target.username || target.id;
        const guildId = interaction.guildId;

        const validWarnings = await WarningService.getWarnings(guildId, target.id);
        const totalWarns = validWarnings.length;

        if (totalWarns === 0) {
            await showWarnings(interaction, createEmbed({
                title: `Warnings: ${label}`,
                description: `User ID: ${target.id}\nThis user has no recorded warnings.`,
            }).setColor(getColor('success')));
            return;
        }

        const embed = createEmbed({
            title: `Warnings: ${label}`,
            description: `User ID: ${target.id}\nTotal Warnings: **${totalWarns}**`,
        }).setColor(getColor('warning'));

        const warningFields = validWarnings
            .map((w, i) => {
                const discordTimestamp = Math.floor(w.timestamp / 1000);
                return {
                    name: `[#${i + 1}] Reason: ${String(w.reason || 'No reason recorded').slice(0, 100)}`,
                    value: `**Moderator:** <@${w.moderatorId}>\n**Date:** <t:${discordTimestamp}:F> (<t:${discordTimestamp}:R>)`,
                    inline: false,
                };
            })
            .slice(0, 25);

        embed.addFields(warningFields);

        const actionRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`warning_delete_specific:${target.id}:${interaction.user.id}`)
                .setLabel('Delete Specific Warning')
                .setStyle(ButtonStyle.Danger),
            new ButtonBuilder()
                .setCustomId(`warning_clear_all:${target.id}:${interaction.user.id}`)
                .setLabel('Clear All Warnings')
                .setStyle(ButtonStyle.Danger),
        );

        await logEvent({
            client,
            guild: interaction.guild,
            event: {
                action: "Warnings Viewed",
                target: `${label} (${target.id})`,
                executor: `${interaction.user.tag} (${interaction.user.id})`,
                reason: `Viewed ${totalWarns} warnings`,
                metadata: {
                    userId: target.id,
                    moderatorId: interaction.user.id,
                    totalWarnings: totalWarns,
                },
            },
        });

        await showWarnings(interaction, embed, actionRow);
    },
};
