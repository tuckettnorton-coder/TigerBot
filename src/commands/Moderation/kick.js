import { hasGuildBypass } from '../../utils/guildAccess.js';
import { SlashCommandBuilder } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { PRIVATE_MODERATION_REPLY, confirmModerationAction } from '../../utils/moderationConfirmation.js';
import { ModerationService } from '../../services/moderation/moderationService.js';
import { TitanBotError, ErrorTypes } from '../../utils/errorHandler.js';

export default {
    data: new SlashCommandBuilder()
        .setName("kick")
        .setDescription("Kick a user from the server")
        .addUserOption((option) =>
            option
                .setName("target")
                .setDescription("The user to kick")
                .setRequired(true),
        )
        .addStringOption((option) =>
            option.setName("reason").setDescription("Reason for the kick"),
        )
        .addAttachmentOption((option) =>
            option.setName("proof").setDescription("Optional proof image (PNG, JPEG, GIF, WebP; up to 8 MB)"),
        ),
    category: "moderation",

    async execute(interaction, config, client) {
        await ModerationService.assertModerationCommandAccess(interaction.member);
        if (!hasGuildBypass(interaction)) await ModerationService.assertWeeklyLimit(interaction.guildId, interaction.user.id, 'kick');

        const targetUser = interaction.options.getUser("target");
        const member = interaction.options.getMember("target");
        const reason = interaction.options.getString("reason") || "No reason provided";
        const proof = interaction.options.getAttachment?.("proof") ?? null;

        if (!targetUser) {
            throw new TitanBotError(
                'Missing target user',
                ErrorTypes.USER_INPUT,
                'You must specify a user to kick.',
                { subtype: 'invalid_user' },
            );
        }

        if (targetUser.id === interaction.user.id) {
            throw new TitanBotError(
                "Cannot kick self",
                ErrorTypes.VALIDATION,
                "You cannot kick yourself.",
            );
        }

        if (targetUser.id === client.user.id) {
            throw new TitanBotError(
                "Cannot kick bot",
                ErrorTypes.VALIDATION,
                "You cannot kick the bot.",
            );
        }

        if (!member) {
            throw new TitanBotError(
                "Target not found",
                ErrorTypes.USER_INPUT,
                "The target user is not currently in this server.",
                { subtype: 'user_not_found' },
            );
        }

        if (!await InteractionHelper.safeDefer(interaction, PRIVATE_MODERATION_REPLY)) return;

        await ModerationService.kickUser({
            guild: interaction.guild,
            member,
            moderator: interaction.member,
            reason,
            proof,
        });

        await ModerationService.recordWeeklyAction(interaction.guildId, interaction.user.id, 'kick');

        await confirmModerationAction(interaction, 'Member kicked.');
    },
};
