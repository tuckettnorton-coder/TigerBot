import { hasGuildBypass } from '../../utils/guildAccess.js';
import {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder,
    UserSelectMenuBuilder, ComponentType, MessageFlags, PermissionFlagsBits
} from 'discord.js';
import { getTemporaryChannelInfo } from '../../utils/database.js';
import { logger } from '../../utils/logger.js';

const PREFIX = 'jtc_voice_controls';
const actions = [
    ['lock', '🔒', 'Lock', 'the voice channel'],
    ['unlock', '🔓', 'Unlock', 'the voice channel'],
    ['ghost', '👻', 'Ghost', 'the voice channel'],
    ['reveal', '👁️', 'Reveal', 'the voice channel'],
    ['unlimited', '♾️', 'Unlimited', 'user limit'],
    ['disconnect', '🔌', 'Disconnect', 'a member'],
    ['block', '🚫', 'Block / Unblock', 'a member'],
    ['increase', '➕', 'Increase', 'the user limit'],
    ['decrease', '➖', 'Decrease', 'the user limit']
];

export function buildVoiceControls(channel, ownerId) {
    const everyone = channel.permissionOverwrites.cache.get(channel.guild.id);
    const locked = everyone?.deny.has(PermissionFlagsBits.Connect) ?? false;
    const hidden = everyone?.deny.has(PermissionFlagsBits.ViewChannel) ?? false;
    const guide = actions.map(([, emoji, label, explanation]) =>
        emoji + ' — **' + label + '** ' + explanation
    ).join('\n');
    const buttons = actions.map(([action, emoji]) =>
        new ButtonBuilder().setCustomId(PREFIX + ':' + channel.id + ':' + action)
            .setEmoji(emoji).setStyle(ButtonStyle.Secondary)
    );
    const status = '-# Owner: <@' + ownerId + '> · ' + (locked ? '🔒 Locked' : '🔓 Open') +
        ' · ' + (hidden ? '👻 Hidden' : '👁️ Visible') +
        ' · Limit: ' + (channel.userLimit || 'Unlimited');
    const panel = new ContainerBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(
            '## Voice Chat Controls\n\nUse the buttons below to control your voice channel. The creator and server administrators can use them.'
        ))
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(new TextDisplayBuilder().setContent('**Button Usage**\n' + guide))
        .addActionRowComponents(
            new ActionRowBuilder().addComponents(buttons.slice(0, 5)),
            new ActionRowBuilder().addComponents(buttons.slice(5))
        )
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(status));
    return {
        flags: MessageFlags.IsComponentsV2,
        components: [panel],
        allowedMentions: { parse: [] }
    };
}

async function getControlAccess(interaction, client, channelId) {
    if (!interaction.guild || interaction.channelId !== channelId) return null;
    const channel = interaction.guild.channels.cache.get(channelId);
    if (!channel || !channel.isVoiceBased() || channel.type !== 2) return null;
    const info = await getTemporaryChannelInfo(client, interaction.guildId, channelId);
    if (!info) return null;
    if (!hasGuildBypass(interaction)) {
        if (info.ownerId !== interaction.user.id) return null;
        if (interaction.guild.voiceStates.cache.get(interaction.user.id)?.channelId !== channelId) return null;
    }
    return { channel, ownerId: info.ownerId };
}

async function selectMember(interaction, client, channel, action) {
    const customId = 'jtc_voice_target_' + interaction.id;
    const row = new ActionRowBuilder().addComponents(
        new UserSelectMenuBuilder().setCustomId(customId)
            .setPlaceholder(action === 'disconnect' ? 'Select a member to disconnect' : 'Select a member to block or unblock')
            .setMinValues(1).setMaxValues(1)
    );
    await interaction.editReply({ content: 'Choose a member below. This menu expires in 60 seconds.', components: [row] });
    const reply = await interaction.fetchReply();
    let selection;
    try {
        selection = await reply.awaitMessageComponent({
            componentType: ComponentType.UserSelect,
            filter: i => i.customId === customId && i.user.id === interaction.user.id,
            time: 60000
        });
    } catch {
        await interaction.editReply({ content: 'Selection expired. Press the button again to retry.', components: [] }).catch(() => {});
        return;
    }
    await selection.deferUpdate();
    try {
        const current = (await getControlAccess(selection, client, channel.id))?.channel;
        if (!current) {
            return await selection.editReply({ content: '❌ You must be the creator in this channel or a server administrator.', components: [] });
        }
        const targetId = selection.values[0];
        if (targetId === interaction.user.id || targetId === client.user.id) {
            return await selection.editReply({ content: '❌ You cannot select yourself or this bot.', components: [] });
        }
        const target = await current.guild.members.fetch(targetId).catch(() => null);
        if (!target) return await selection.editReply({ content: '❌ Member not found.', components: [] });
        if (action === 'disconnect') {
            if (target.voice.channelId !== current.id) {
                return await selection.editReply({ content: '❌ That member is not in your voice channel.', components: [] });
            }
            await target.voice.disconnect('Temporary voice channel owner disconnected member');
            return await selection.editReply({ content: '✅ Member disconnected.', components: [] });
        }
        if (target.permissions.has(PermissionFlagsBits.Administrator)) {
            return await selection.editReply({ content: '❌ Discord administrators cannot be blocked by channel permissions.', components: [] });
        }
        const blocked = current.permissionOverwrites.cache.get(targetId)?.deny.has(PermissionFlagsBits.Connect);
        await current.permissionOverwrites.edit(target, { Connect: blocked ? null : false });
        if (!blocked && target.voice.channelId === current.id) {
            try {
                await target.voice.disconnect('Temporary voice channel owner blocked member');
            } catch (error) {
                logger.warn('JTC blocked member but could not disconnect them:', error);
                return await selection.editReply({ content: '⚠️ Member blocked from rejoining, but could not be disconnected automatically.', components: [] });
            }
        }
        return await selection.editReply({ content: blocked ? '✅ Member unblocked.' : '✅ Member blocked from joining.', components: [] });
    } catch (error) {
        logger.warn('JTC voice member control failed:', error);
        await selection.editReply({ content: '❌ Could not complete that action. Check the bot permissions and try again.', components: [] }).catch(() => {});
    }
}

export default {
    name: PREFIX,
    async execute(interaction, client, [channelId, action]) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const access = await getControlAccess(interaction, client, channelId);
        const channel = access?.channel;
        if (!channel) return await interaction.editReply('❌ You must be the creator in this channel or a server administrator.');
        if (!actions.some(([key]) => key === action)) return await interaction.editReply('❌ Unknown voice control.');
        if (action === 'disconnect' || action === 'block') return selectMember(interaction, client, channel, action);

        try {
            let updated = channel;
            switch (action) {
                case 'lock':
                case 'unlock':
                    await channel.permissionOverwrites.edit(channel.guild.roles.everyone, { Connect: action === 'unlock' });
                    break;
                case 'ghost':
                case 'reveal':
                    await channel.permissionOverwrites.edit(channel.guild.roles.everyone, { ViewChannel: action === 'reveal' ? null : false });
                    break;
                case 'unlimited':
                    updated = await channel.setUserLimit(0);
                    break;
                case 'increase':
                    updated = await channel.setUserLimit(Math.min(99, channel.userLimit ? channel.userLimit + 1 : Math.max(1, channel.members.size + 1)));
                    break;
                case 'decrease':
                    updated = await channel.setUserLimit(Math.max(1, channel.userLimit ? channel.userLimit - 1 : Math.min(99, channel.members.size)));
                    break;
            }
            updated = await channel.guild.channels.fetch(channel.id, { force: true }) || updated;
            try {
                const panel = buildVoiceControls(updated, access.ownerId);
                if (!interaction.message.flags.has(MessageFlags.IsComponentsV2)) {
                    // Clear the previous embed when upgrading an existing panel.
                    panel.embeds = [];
                    panel.content = null;
                }
                await interaction.message.edit(panel);
            } catch (error) {
                logger.warn('JTC voice control changed but panel refresh failed:', error);
                return await interaction.editReply('⚠️ Setting changed, but the control panel could not be refreshed.');
            }
            await interaction.editReply('✅ Voice channel updated.');
        } catch (error) {
            logger.warn('JTC voice control failed:', error);
            await interaction.editReply('❌ Could not update the voice channel. Check the bot permissions and try again.');
        }
    }
};
