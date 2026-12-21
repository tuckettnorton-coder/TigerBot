import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MemoryStorage } from '../src/utils/memoryStorage.js';
import {
    remainingCountdownMs, toggleCountdownState, saveCountdown, loadCountdown, listCountdownIds,
} from '../src/services/countdownStore.js';
import { activeCountdowns, startCountdown, restoreCountdowns, countdownButtonHandler } from '../src/handlers/countdownButtons.js';

const guildId = '123456789012345678', channelId = '223456789012345678', botId = '323456789012345678';
const stateFor = (id, opts = {}) => ({
    id, guildId, channelId, messageId: id + '-message', title: id,
    status: 'running', endTime: Date.now() + 60000, remainingTime: 60000, ...opts,
});

function clearRuntimes() {
    for (const runtime of activeCountdowns.values()) clearInterval(runtime.interval);
    activeCountdowns.clear();
}

function fixture(db, states) {
    const edits = new Map();
    const messages = new Map(states.map(state => [state.messageId, {
        id: state.messageId, author: { id: botId },
        async edit(payload) { edits.set(state.id, payload); },
    }]));
    const client = { db, user: { id: botId }, channels: {
        async fetch(id) {
            assert.equal(id, channelId);
            return { guildId, messages: { async fetch(messageId) { return messages.get(messageId); } } };
        },
    }};
    return { client, messages, edits };
}

function interactionFor(client, message, id, action) {
    let response;
    return {
        interaction: {
            customId: `countdown_${action}:${id}`, client, guildId, channelId, message,
            memberPermissions: { has: () => true },
            async deferReply() {},
            async editReply(payload) { response = payload.content; },
        },
        response: () => response,
    };
}

test('absolute deadlines and paused durations are calculated without counting downtime twice', () => {
    const running = stateFor('timer', { endTime: 10000, remainingTime: 10000 });
    assert.equal(remainingCountdownMs(running, 4000), 6000);
    const paused = toggleCountdownState(running, 4000);
    assert.equal(paused.status, 'paused');
    assert.equal(remainingCountdownMs(paused, 30000), 6000);
    const resumed = toggleCountdownState(paused, 30000);
    assert.equal(resumed.endTime, 36000);
    assert.equal(remainingCountdownMs(resumed, 35000), 1000);
    assert.equal(toggleCountdownState(running, 20000).status, 'finished');
});

test('countdown restart restores running and paused timers, finishes elapsed timers, and preserves controls', async (t) => {
    clearRuntimes();
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tiger-countdown-test-'));
    t.after(async () => { clearRuntimes(); await rm(dir, { recursive: true, force: true }); });
    const filePath = path.join(dir, 'tigerbot-memory.json');
    const storage = new MemoryStorage({ filePath });
    // Initialize once before concurrent use, like TigerBot's database startup.
    await storage.initialize();
    const running = stateFor('running');
    const paused = stateFor('paused', { status: 'paused', endTime: 1000, remainingTime: 20000 });
    const elapsed = stateFor('elapsed', { endTime: Date.now() - 1000 });
    for (const state of [running, paused, elapsed]) await saveCountdown(storage, state);

    const restarted = new MemoryStorage({ filePath });
    await restarted.initialize();
    const { client, messages, edits } = fixture(restarted, [running, paused, elapsed]);
    await restoreCountdowns(client);
    assert.equal(activeCountdowns.size, 2);
    assert.equal(activeCountdowns.get('paused').state.remainingTime, 20000);
    assert.equal((await loadCountdown(restarted, 'running')).endTime, running.endTime);
    assert.equal(await loadCountdown(restarted, 'elapsed'), null);
    assert.equal(edits.get('elapsed').components.length, 0);
    assert.deepEqual(new Set(await listCountdownIds(restarted)), new Set(['running', 'paused']));
    const initialRuntime = activeCountdowns.get('running');
    await restoreCountdowns(client);
    assert.equal(activeCountdowns.get('running'), initialRuntime);

    const pause = interactionFor(client, messages.get(running.messageId), running.id, 'pause');
    await countdownButtonHandler(pause.interaction, client);
    assert.match(pause.response(), /paused/);
    const pausedSaved = await loadCountdown(restarted, 'running');
    assert.equal(pausedSaved.status, 'paused');
    const frozen = pausedSaved.remainingTime;

    clearRuntimes();
    const again = new MemoryStorage({ filePath });
    await again.initialize();
    const next = fixture(again, [running, paused]);
    await restoreCountdowns(next.client);
    assert.equal(activeCountdowns.get('running').state.remainingTime, frozen);
    const resume = interactionFor(next.client, next.messages.get(running.messageId), running.id, 'pause');
    await countdownButtonHandler(resume.interaction, next.client);
    assert.match(resume.response(), /resumed/);
    assert.equal((await loadCountdown(again, running.id)).status, 'running');
    const cancel = interactionFor(next.client, next.messages.get(running.messageId), running.id, 'cancel');
    await countdownButtonHandler(cancel.interaction, next.client);
    assert.match(cancel.response(), /cancelled/);
    assert.equal(await loadCountdown(again, running.id), null);
    assert.equal(activeCountdowns.has(running.id), false);
    assert.deepEqual(next.edits.get(running.id).components, []);
});

test('a failed initial countdown write does not start an unsaved timer or publish controls', async (t) => {
    clearRuntimes();
    t.after(clearRuntimes);
    const state = stateFor('reject');
    const { client, messages, edits } = fixture({ async set() { return false; } }, [state]);
    await assert.rejects(startCountdown(client, state, messages.get(state.messageId)), /storage write failed/);
    assert.equal(activeCountdowns.has(state.id), false);
    assert.equal(edits.size, 0);
});

test('terminal state is saved even if editing the Discord message fails, and can be recovered afterward', async (t) => {
    clearRuntimes();
    t.after(clearRuntimes);
    const db = new MemoryStorage();
    await db.initialize();
    const state = stateFor('recover-terminal');
    const { client, messages } = fixture(db, [state]);
    const msg = messages.get(state.messageId);
    await startCountdown(client, state, msg);
    msg.edit = async () => { throw new Error('Discord temporarily unavailable'); };
    const cancel = interactionFor(client, msg, state.id, 'cancel');
    await countdownButtonHandler(cancel.interaction, client);
    assert.match(cancel.response(), /saved/);
    assert.equal((await loadCountdown(db, state.id)).status, 'cancelled');
    clearRuntimes();
    const next = fixture(db, [state]);
    await restoreCountdowns(next.client);
    assert.equal(await loadCountdown(db, state.id), null);
    assert.deepEqual(next.edits.get(state.id).components, []);
});
