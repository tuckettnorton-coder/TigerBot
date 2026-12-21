// Only durable state (not Discord objects or running interval handles) is
// saved. A running countdown uses an absolute end time; a paused one keeps
// its exact remaining duration across restarts.
export const COUNTDOWN_PREFIX = 'countdowns:';
const keyFor = id => COUNTDOWN_PREFIX + id;

export function remainingCountdownMs(state, now = Date.now()) {
    if (state.status === 'finished') return 0;
    return Math.max(0, state.status === 'paused' ? state.remainingTime : state.endTime - now);
}

export function isTerminalCountdown(state) {
    return state.status === 'finished' || state.status === 'cancelled';
}

export function finishCountdownState(state) {
    return { ...state, status: 'finished', remainingTime: 0 };
}

export function toggleCountdownState(state, now = Date.now()) {
    if (state.status === 'paused') {
        return { ...state, status: 'running', endTime: now + state.remainingTime };
    }
    if (state.status !== 'running') return state;
    const remainingTime = remainingCountdownMs(state, now);
    if (remainingTime === 0) return finishCountdownState(state);
    return { ...state, status: 'paused', remainingTime };
}

export function validCountdownState(state, id) {
    return Boolean(state && state.id === id && typeof id === 'string' && (typeof state.guildId === 'string' || state.guildId === null)
        && typeof state.channelId === 'string' && typeof state.messageId === 'string'
        && typeof state.title === 'string'
        && ['running', 'paused', 'finished', 'cancelled'].includes(state.status)
        && Number.isFinite(state.endTime) && Number.isFinite(state.remainingTime)
        && state.remainingTime >= 0);
}

export async function saveCountdown(db, state) {
    if (!validCountdownState(state, state?.id) || !state.id) throw new Error('Invalid countdown state');
    if (await db.set(keyFor(state.id), state, null) !== true) throw new Error('Countdown storage write failed');
}

export async function loadCountdown(db, id) {
    const key = keyFor(id);
    const value = typeof db.getDurable === 'function'
        ? await db.getDurable(key, null)
        : await db.get(key, null);
    if (value === null) return null;
    if (!validCountdownState(value, id)) throw new Error('Saved countdown state is invalid');
    return value;
}

export async function listCountdownIds(db) {
    const keys = await db.list(COUNTDOWN_PREFIX);
    return keys.filter(key => key.startsWith(COUNTDOWN_PREFIX)).map(key => key.slice(COUNTDOWN_PREFIX.length));
}

export async function removeCountdown(db, id) {
    if (await db.delete(keyFor(id)) !== true) throw new Error('Countdown storage cleanup failed');
}
