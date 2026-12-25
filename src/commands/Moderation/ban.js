import { hasGuildBypass } from '../../utils/guildAccess.js';
import { SlashCommandBuilder } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { PRIVATE_MODERATION_REPLY, confirmModerationAction } from '../../utils/moderationConfirmation.js';
import { ModerationService } from '../../services/moderation/moderationService.js';
import { TitanBotError, ErrorTypes } from '../../utils/errorHandler.js';

export default {
    data: new SlashCommandBuilder()
        .setName("ban")
        .setDescription("Ban a user from the server")
        .addUserOption((option) =>
            option
                .setName("target")
                .setDescription("The user to ban")
                .setRequired(true),
        )
        .addStringOption((option) =>
            option.setName("reason").setDescription("Reason for the ban"),
        )
        .addAttachmentOption((option) =>
            option.setName("proof").setDescription("Optional proof image (PNG, JPEG, GIF, WebP; up to 8 MB)"),
        ),
    category: "moderation",

    async execute(interaction, config, client) {
        await ModerationService.assertModerationCommandAccess(interaction.member);
        if (!hasGuildBypass(interaction)) await ModerationService.assertWeeklyLimit(interaction.guildId, interaction.user.id, 'ban');

        const user = interaction.options.getUser("target");
        const reason = interaction.options.getString("reason") || "No reason provided";
        const proof = interaction.options.getAttachment?.("proof") ?? null;

        if (!user) {
            throw new TitanBotError(
                'Missing target user',
                ErrorTypes.USER_INPUT,
                'You must specify a user to ban.',
                { subtype: 'invalid_user' },
            );
        }

        if (user.id === interaction.user.id) {
            throw new TitanBotError(
                'Cannot ban self',
                ErrorTypes.VALIDATION,
                'You cannot ban yourself.',
            );
        }
        if (user.id === client.user.id) {
            throw new TitanBotError(
                'Cannot ban bot',
                ErrorTypes.VALIDATION,
                'You cannot ban the bot.',
            );
        }

        if (!await InteractionHelper.safeDefer(interaction, PRIVATE_MODERATION_REPLY)) return;

        await ModerationService.banUser({
            guild: interaction.guild,
            user,
            moderator: interaction.member,
            delegatedBan: interaction.isChatInputCommand?.() === true && !interaction._isPrefixCommand,
            reason,
            proof,
        });

        await ModerationService.recordWeeklyAction(interaction.guildId, interaction.user.id, 'ban');

        await confirmModerationAction(interaction, 'Member banned.');
    },
};
