// Voice moderation logs are independent of the existing timeout/kick/ban system.
// Only a Discord audit entry (not a voice-state change by itself) can generate a log.
export const VOICE_MODERATION_LOG_CHANNELS = Object.freeze({
  mute: '1584460102369419276',
  deafen: '1584460345777455255',
  disconnect: '1584460544176431225',
});

const ACTION_WINDOW = 10_000;
const SETTLE_MS = 5_000;
const RETENTION_MS = 60_000;
const MAX_OBSERVATIONS = 2000;
const MAX_AUDITS = 2000;
const DISCORD_EPOCH = 1420070400000;
const ACTIONS = {
  mute: { title: 'Member server muted', color: 0xfee75c },
  deafen: { title: 'Member server deafened', color: 0xfaa61a },
  disconnect: { title: 'Member disconnected from voice', color: 0xed4245 },
};

function auditTime(entry) {
  return entry.createdTimestamp ?? Number((BigInt(entry.id) >> 22n) + BigInt(DISCORD_EPOCH));
}

function memberId(entry) {
  return entry.targetId ?? entry.target?.id ?? entry.target?.user?.id ?? null;
}

function disconnectChannelId(entry) {
  return entry.extra?.channel?.id ?? entry.extra?.channelId ?? entry.extra?.channel_id ?? null;
}

function disconnectCount(entry) {
  const count = Number(entry.extra?.count ?? 1);
  return Number.isSafeInteger(count) && count > 0 ? count : 1;
}

export function voiceAuditTypes(entry) {
  if (entry.action === 27) return ['disconnect'];
  if (entry.action !== 24) return [];
  return [
    ...(entry.changes?.some(c => c.key === 'mute' && c.new === true && c.old !== true) ? ['mute'] : []),
    ...(entry.changes?.some(c => c.key === 'deaf' && c.new === true && c.old !== true) ? ['deafen'] : []),
  ];
}

export function voiceObservations(oldState, newState, at = Date.now()) {
  const userId = newState.id ?? newState.member?.id ?? oldState.id ?? oldState.member?.id;
  if (!userId) return [];
  const oldChannelId = oldState.channelId ?? oldState.channel?.id;
  const newChannelId = newState.channelId ?? newState.channel?.id;
  const observations = [];
  const observe = (type, channelId, channel) => {
    if (channelId) observations.push({ type, userId, channelId, channelName: channel?.name, at });
  };
  if (newState.serverMute === true && oldState.serverMute !== true) observe('mute', newChannelId, newState.channel);
  if (newState.serverDeaf === true && oldState.serverDeaf !== true) observe('deafen', newChannelId, newState.channel);
  if (oldChannelId && !newChannelId) observe('disconnect', oldChannelId, oldState.channel);
  return observations;
}

// Discord typically provides only the executor and a count for a disconnect,
// not the disconnected user's ID. Match only an unambiguous nearby departure;
// even that is explicitly marked as an inference, not a verified identity.
export function matchVoiceAction(action, observations, audits) {
  const { type, entry, at, count } = action;
  const target = memberId(entry);
  const channelId = type === 'disconnect' ? disconnectChannelId(entry) : null;
  const nearby = observations.filter(o => o.type === type && Math.abs(o.at - at) <= ACTION_WINDOW &&
    (!target || target === o.userId) && (!channelId || channelId === o.channelId));

  if (type !== 'disconnect' || target) {
    const channels = new Set(nearby.map(o => o.channelId));
    return { matches: channels.size === 1 ? [nearby[0]] : [], inferred: false };
  }

  // A second targetless disconnect audit could explain the same departure(s).
  // Do not assign members to staff in this situation.
  const competing = audits.some(other => other !== action && other.type === 'disconnect' &&
    !memberId(other.entry) && !other.deliveredWithMatch && Math.abs(other.at - at) <= ACTION_WINDOW * 2 &&
    (!disconnectChannelId(other.entry) || !channelId || disconnectChannelId(other.entry) === channelId));
  const uniqueUsers = new Set(nearby.map(o => o.userId));
  if (competing || nearby.length !== count || uniqueUsers.size !== count) {
    return { matches: [], inferred: false };
  }
  return { matches: nearby, inferred: true };
}

function userLabel(id) {
  return id ? `<@${id}> (\`${id}\`)` : 'Unknown (not supplied by Discord)';
}

function channelLabel(id, name) {
  if (!id) return 'Unknown (voice channel could not be verified)';
  return `<#${id}>${name ? ` — ${name}` : ''} (\`${id}\`)`;
}

function truncate(value) {
  return String(value).slice(0, 1024).replace(/[\uD800-\uDBFF]$/, '');
}

export function buildVoiceModerationEmbed(action, match, guild) {
  const { type, entry, at, count, approximateTime } = action;
  const target = memberId(entry);
  const executor = entry.executorId ?? entry.executor?.id;
  const botId = guild.client.user?.id;
  const ownBot = executor && executor === botId;
  let reason = entry.reason || 'No reason provided';
  const marker = ownBot ? /^\[TigerBot moderator:(\d{17,20})\] /.exec(reason) : null;
  if (marker) reason = reason.slice(marker[0].length) || 'No reason provided';
  const confirmedChannel = type === 'disconnect' ? disconnectChannelId(entry) : null;
  const member = target ? userLabel(target) :
    match.inferred ? match.matches.map(o => userLabel(o.userId)).join('\n') : userLabel(null);
  const vc = confirmedChannel ? channelLabel(confirmedChannel, entry.extra?.channel?.name) :
    match.matches.length ? match.matches.map(o =>
      (type === 'disconnect' && match.matches.length > 1 ? userLabel(o.userId) + ' — ' : '') +
      channelLabel(o.channelId, o.channelName)).join('\n') : channelLabel(null);
  const fields = [
    { name: match.inferred ? 'Likely member(s)' : 'User', value: truncate(member), inline: true },
    { name: 'Moderator / executor', value: userLabel(marker?.[1] ?? executor), inline: true },
    { name: type === 'disconnect' ? 'Disconnected from' : 'Voice channel', value: truncate(vc), inline: false },
    { name: approximateTime ? 'Action observed at (approximate)' : 'Action time',
      value: `<t:${Math.floor(at / 1000)}:F> (<t:${Math.floor(at / 1000)}:R>)`, inline: false },
    { name: 'Reason', value: truncate(reason), inline: false },
  ];
  if (type === 'disconnect') fields.push({ name: 'Members disconnected', value: String(count), inline: true });
  if (match.inferred) fields.push({ name: 'Attribution', value: 'Discord confirms the executor and disconnect count. Member and voice channel are inferred from recent voice-state changes, not confirmed by the audit log.' });
  else if (type === 'disconnect' && !target) fields.push({ name: 'Attribution', value: 'Discord confirms the executor and disconnect count, but the affected member could not be identified reliably.' });
  else if (!confirmedChannel && !match.matches.length) fields.push({ name: 'Attribution', value: 'Discord confirms the member and executor, but the voice channel at the time could not be verified.' });
  if (marker) fields.push({ name: 'Source', value: `TigerBot command via ${userLabel(executor)}` });
  else if (ownBot || entry.executor?.bot) fields.push({ name: 'Source', value: 'Bot action; original moderator not verified.' });
  return { ...ACTIONS[type], fields, timestamp: new Date(at).toISOString(), footer: { text: `TigerBot voice moderation • Audit log ID: ${entry.id}` } };
}

export class VoiceModerationLogger {
  constructor({ logger = console, now = Date.now, schedule = setTimeout, startedAt = now() } = {}) {
    this.logger = logger;
    this.now = now;
    this.schedule = schedule;
    this.startedAt = startedAt;
    this.guilds = new Map();
  }

  isTarget(guild) {
    return Object.values(VOICE_MODERATION_LOG_CHANNELS).some(id => guild.channels.cache.has(id));
  }

  state(guild) {
    if (!this.guilds.has(guild.id)) this.guilds.set(guild.id, { observations: [], audits: [], seen: new Map(), polls: new Map() });
    const state = this.guilds.get(guild.id);
    const cutoff = this.now() - RETENTION_MS;
    state.observations = state.observations.filter(o => o.at >= cutoff).slice(-MAX_OBSERVATIONS);
    state.audits = state.audits.filter(a => a.at >= cutoff).slice(-MAX_AUDITS);
    // Bound deduplication state, retaining recent entries and disconnect counters.
    while (state.seen.size > MAX_AUDITS) state.seen.delete(state.seen.keys().next().value);
    return state;
  }

  observe(oldState, newState) {
    const guild = newState.guild ?? oldState.guild;
    if (!guild || !this.isTarget(guild)) return;
    const observations = voiceObservations(oldState, newState, this.now());
    if (!observations.length) return;
    const state = this.state(guild);
    state.observations.push(...observations);
    for (const kind of new Set(observations.map(o => o.type === 'disconnect' ? 27 : 24))) {
      // Gateway audit events usually arrive immediately; audit fetches also catch
      // delayed entries and count increases on grouped disconnect audit entries.
      if (state.polls.has(kind)) continue;
      state.polls.set(kind, true);
      this.later(() => this.poll(guild, state, kind, false), 2000);
      this.later(() => this.poll(guild, state, kind, true), 6500);
    }
  }

  later(work, ms) {
    this.schedule(() => Promise.resolve().then(work).catch(error => this.logger.error('Voice moderation log:', error)), ms)?.unref?.();
  }

  async poll(guild, state, kind, last) {
    // Clear before the final fetch so a new voice action can schedule another scan.
    if (last) state.polls.delete(kind);
    try {
      const page = await guild.fetchAuditLogs({ type: kind, limit: 50 });
      for (const entry of [...page.entries.values()].reverse()) this.handleEntry(entry, guild);
    } catch (error) {
      this.logger.warn?.(`Voice moderation audit fetch failed in ${guild.id}:`, error);
    }
  }

  handleEntry(entry, guild) {
    if (!this.isTarget(guild)) return;
    const types = voiceAuditTypes(entry);
    if (!types.length) return;
    const state = this.state(guild);
    const createdAt = auditTime(entry);
    const now = this.now();
    for (const type of types) {
      // Old entries from the fallback scan establish a baseline, but aren't
      // replayed as new actions after startup.
      const key = `${entry.id}:${type}`;
      const count = type === 'disconnect' ? disconnectCount(entry) : 1;
      const previous = state.seen.get(key);
      if (previous != null && count <= previous) continue;
      state.seen.set(key, count);
      const increased = previous != null && type === 'disconnect';
      if (!increased && (createdAt < this.startedAt || now - createdAt > RETENTION_MS)) continue;
      // Discord merges rapid disconnects into a single audit entry. If the
      // original log is still waiting for voice states, report the whole batch.
      const pending = increased && state.audits.find(a => a.entry.id === entry.id &&
        a.type === type && !a.match && !a.deliveryStarted);
      if (pending) {
        pending.entry = entry;
        pending.count += count - previous;
        pending.approximateTime = true;
        continue;
      }
      const action = { type, entry, at: increased ? now : createdAt,
        count: increased ? count - previous : count, approximateTime: increased };
      state.audits.push(action);
      this.later(() => this.deliver(guild, state, action), SETTLE_MS);
    }
  }

  async deliver(guild, state, action, attempt = 0) {
    action.deliveryStarted = true;
    const channelId = VOICE_MODERATION_LOG_CHANNELS[action.type];
    // Require the dedicated channel to exist in this guild; never send elsewhere.
    try {
      const channel = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId);
      if (!channel?.isTextBased() || typeof channel.send !== 'function' || channel.guildId !== guild.id) {
        throw new Error(`Missing or invalid voice moderation log channel ${channelId}`);
      }
      const match = action.match ??= matchVoiceAction(action, state.observations, state.audits);
      const embed = buildVoiceModerationEmbed(action, match, guild);
      await channel.send({ embeds: [embed], allowedMentions: { parse: [] },
        // Each action type uses a different nonce even for a combined mute/deafen.
        nonce: `${action.entry.id}:${action.type[0]}:${disconnectCount(action.entry)}`.slice(0, 25), enforceNonce: true });
      if (match.inferred) {
        action.deliveredWithMatch = true;
        state.observations = state.observations.filter(o => !match.matches.includes(o));
      }
    } catch (error) {
      this.logger.error(`Could not deliver voice moderation audit ${action.entry.id}:`, error);
      if (attempt < 2) this.later(() => this.deliver(guild, state, action, attempt + 1), 3000);
    }
  }
}
