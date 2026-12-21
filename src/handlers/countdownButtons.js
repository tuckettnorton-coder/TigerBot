import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { successEmbed } from '../utils/embeds.js';
import { logger } from '../utils/logger.js';
import { Mutex } from '../utils/mutex.js';
import {
    remainingCountdownMs, isTerminalCountdown, finishCountdownState, toggleCountdownState,
    saveCountdown, loadCountdown, listCountdownIds, removeCountdown,
} from '../services/countdownStore.js';

export const activeCountdowns = new Map();
const restoringClients = new WeakSet();
const lockKey = id => `countdown-runtime:${id}`;

export function createControlButtons(countdownId, isPaused = false) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`countdown_pause:${countdownId}`)
            .setLabel(isPaused ? "▶️ Resume" : "⏸️ Pause")
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId(`countdown_cancel:${countdownId}`)
            .setLabel("❌ Cancel")
            .setStyle(ButtonStyle.Danger),
    );
}

export function formatTime(seconds) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;

    return [
        h > 0 ? h.toString().padStart(2, "0") : null,
        m.toString().padStart(2, "0"),
        s.toString().padStart(2, "0"),
    ].filter(Boolean).join(":");
}

const messageIsGone = error => [10003, 10008].includes(Number(error?.code));

function payloadFor(state) {
    if (state.status === 'finished') {
        return { embeds: [successEmbed(`⏱️ ${state.title} (Finished!)`, "⏰ Time's up!")], components: [] };
    }
    if (state.status === 'cancelled') {
        return { embeds: [successEmbed(`⏱️ ${state.title} (Cancelled)`, "The countdown was cancelled.")], components: [] };
    }
    return {
        embeds: [successEmbed(`⏱️ ${state.title}`,
            `Time remaining: **${formatTime(Math.ceil(remainingCountdownMs(state) / 1000))}**`)],
        components: [createControlButtons(state.id, state.status === 'paused')],
    };
}

function dispose(runtime) {
    clearInterval(runtime.interval);
    if (activeCountdowns.get(runtime.state.id) === runtime) activeCountdowns.delete(runtime.state.id);
}

// State transitions are saved before changing the displayed message. If a
// terminal message edit fails temporarily, retain its saved state for retry.
async function updateRuntime(runtime) {
    const db = runtime.client.db;
    if (runtime.messageGone) {
        await removeCountdown(db, runtime.state.id);
        dispose(runtime);
        return;
    }

    if (runtime.state.status === 'running' && remainingCountdownMs(runtime.state) === 0) {
        const next = finishCountdownState(runtime.state);
        await saveCountdown(db, next);
        runtime.state = next;
        runtime.dirty = true;
    }

    if (isTerminalCountdown(runtime.state)) {
        if (!runtime.terminalRendered) {
            await runtime.message.edit(payloadFor(runtime.state));
            runtime.terminalRendered = true;
        }
        // Remove the durable record only once Discord reflects the result.
        await removeCountdown(db, runtime.state.id);
        dispose(runtime);
    } else if (runtime.dirty || runtime.state.status === 'running') {
        await runtime.message.edit(payloadFor(runtime.state));
        runtime.dirty = false;
    }
    runtime.retryAt = 0;
}

async function attemptUpdate(runtime) {
    try {
        await updateRuntime(runtime);
        return true;
    } catch (error) {
        if (messageIsGone(error)) runtime.messageGone = true;
        runtime.retryAt = Date.now() + 15000;
        logger.warn(`Could not update countdown ${runtime.state.id}; saved state will be retried:`, error);
        return false;
    }
}

function attachRuntime(client, state, message) {
    const existing = activeCountdowns.get(state.id);
    if (existing) return existing;
    const runtime = {
        client, state, message,
        interval: null, updating: false, dirty: true,
        terminalRendered: false, messageGone: false, retryAt: 0,
    };
    activeCountdowns.set(state.id, runtime);

    runtime.interval = setInterval(() => {
        if (runtime.updating || runtime.retryAt > Date.now()) return;
        if (runtime.state.status === 'paused' && !runtime.dirty && !runtime.messageGone) return;
        runtime.updating = true;
        void Mutex.runExclusive(lockKey(state.id), async () => {
            if (activeCountdowns.get(state.id) === runtime) await attemptUpdate(runtime);
        }).catch(error => logger.error('Countdown update error:', error)).finally(() => {
            runtime.updating = false;
        });
    }, 1000);
    runtime.interval.unref?.();
    return runtime;
}

export async function startCountdown(client, state, message) {
    return Mutex.runExclusive(lockKey(state.id), async () => {
        // No active controls are published until the initial record is saved.
        await saveCountdown(client.db, state);
        const runtime = attachRuntime(client, state, message);
        return attemptUpdate(runtime);
    });
}

export async function restoreCountdowns(client) {
    if (!client.db || restoringClients.has(client)) return;
    restoringClients.add(client);
    try {
        const ids = await listCountdownIds(client.db);
        for (const id of ids) {
            try {
                await Mutex.runExclusive(lockKey(id), async () => {
                    if (activeCountdowns.has(id)) return;
                    const state = await loadCountdown(client.db, id);
                    if (!state) return;
                    let message;
                    try {
                        const channel = await client.channels.fetch(state.channelId);
                        if (!channel?.messages || (channel.guildId ?? null) !== state.guildId) {
                            throw new Error('Saved countdown channel is unavailable');
                        }
                        message = await channel.messages.fetch(state.messageId);
                        if (!message || message.author?.id !== client.user?.id) {
                            throw new Error('Saved countdown message is not available or bot-owned');
                        }
                    } catch (error) {
                        if (messageIsGone(error)) {
                            await removeCountdown(client.db, id);
                            return;
                        }
                        throw error;
                    }
                    const runtime = attachRuntime(client, state, message);
                    // Running countdowns include downtime; paused countdowns
                    // keep their remaining duration; expired timers finish now.
                    await attemptUpdate(runtime);
                });
            } catch (error) {
                logger.warn(`Could not restore countdown ${id}; will retry:`, error);
            }
        }
    } finally {
        restoringClients.delete(client);
    }
}

function belongsToMessage(state, interaction, client) {
    return state.guildId === (interaction.guildId ?? null)
        && state.channelId === interaction.channelId
        && state.messageId === interaction.message?.id
        && interaction.message?.author?.id === client.user?.id;
}

export async function countdownButtonHandler(interaction, client = interaction.client) {
    const [buttonId, id] = interaction.customId.split(':');
    if (!id || !['countdown_pause', 'countdown_cancel'].includes(buttonId)) return;
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages)
        && !interaction.member?.permissions?.has(PermissionFlagsBits.ManageMessages)) {
        return interaction.reply({
            content: 'You need the "Manage Messages" permission to control countdowns.',
            flags: MessageFlags.Ephemeral,
        });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
        const response = await Mutex.runExclusive(lockKey(id), async () => {
            let runtime = activeCountdowns.get(id);
            if (!runtime) {
                // Controls can rehydrate the state even before startup recovery
                // finishes or if the earlier restoration was temporarily blocked.
                const saved = await loadCountdown(client.db, id);
                if (!saved || !belongsToMessage(saved, interaction, client)) {
                    return 'This countdown has expired or was cancelled.';
                }
                runtime = attachRuntime(client, saved, interaction.message);
            }
            if (!belongsToMessage(runtime.state, interaction, client)) {
                return 'This countdown does not belong to this message.';
            }

            if (isTerminalCountdown(runtime.state)
                || (runtime.state.status === 'running' && remainingCountdownMs(runtime.state) === 0)) {
                await attemptUpdate(runtime);
                return 'This countdown has already ended.';
            }

            let next;
            let confirmation;
            if (buttonId === 'countdown_cancel') {
                next = { ...runtime.state, status: 'cancelled' };
                confirmation = '❌ Countdown cancelled!';
            } else {
                next = toggleCountdownState(runtime.state);
                confirmation = next.status === 'paused' ? '⏸️ Countdown paused!'
                    : next.status === 'running' ? '▶️ Countdown resumed!' : '⏰ Countdown finished!';
            }

            await saveCountdown(client.db, next);
            runtime.state = next;
            runtime.dirty = true;
            const shown = await attemptUpdate(runtime);
            return confirmation + (shown ? '' : ' The change was saved; the message will be updated when Discord is available.');
        });
        await interaction.editReply({ content: response });
    } catch (error) {
        logger.error('Countdown button handler error:', error);
        await interaction.editReply({ content: 'Could not save the countdown change. Please try again when storage is available.' }).catch(() => {});
    }
}

export default countdownButtonHandler;
