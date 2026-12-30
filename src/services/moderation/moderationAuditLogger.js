// Dedicated moderation audit log; independent of configurable command/case logs.
// Discord audit action types: MEMBER_KICK = 20, MEMBER_BAN_ADD = 22, MEMBER_UPDATE = 24.
import { loadModerationProof, deleteModerationProof } from './moderationProof.js';

export const MODERATION_LOG_CHANNELS = Object.freeze({
  ban: '1584348191770550292',
  kick: '1584348254710009866',
  timeout: '1584348302596505802',
});

const OVERLAP_MS = 5 * 60_000;
const POLL_MS = 30_000;
const DISCORD_EPOCH = 1420070400000;
const STARTED_AT = Date.now();

function entryTime(entry) {
  return entry.createdTimestamp ?? Number((BigInt(entry.id) >> 22n) + BigInt(DISCORD_EPOCH));
}

function timestamp(value) {
  if (value == null) return null;
  const parsed = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function classifyModerationEntry(entry) {
  if (entry.action === 22) return { type: 'ban', title: 'Member banned', color: 0xed4245 };
  if (entry.action === 20) return { type: 'kick', title: 'Member kicked', color: 0xfaa61a };
  if (entry.action !== 24) return null;

  const change = entry.changes?.find(item => item.key === 'communication_disabled_until');
  // Ignore unrelated updates, expiration, and timeout removals.
  const endsAt = timestamp(change?.new);
  const oldEnd = timestamp(change?.old);
  if (endsAt == null || endsAt <= entryTime(entry) || endsAt === oldEnd) return null;
  return {
    type: 'timeout', title: oldEnd > entryTime(entry) ? 'Timeout changed' : 'Member timed out',
    color: 0xfee75c, endsAt,
  };
}

// The marker is interpreted ONLY when the executor is this bot. Other bots' reasons
// are preserved verbatim and their claimed moderator is never treated as verified.
export function moderatorAuditReason(moderatorId, reason, proofId = null, requestId = null) {
  const proofMarker = /^[a-f0-9]{32}$/.test(proofId ?? '') ? ` proof:${proofId}` : '';
  const requestMarker = /^\d{17,20}$/.test(requestId ?? '') ? ` request:${requestId}` : '';
  const prefix = `[TigerBot moderator:${moderatorId}${proofMarker}${requestMarker}] `;
  return prefix + String(reason || 'No reason provided').slice(0, 512 - prefix.length).replace(/[\uD800-\uDBFF]$/, '');
}

function ownModerationMarker(entry, botId, executor = entry.executor) {
  const executorId = entry.executorId ?? executor?.id;
  if (!executorId || executorId !== botId) return null;
  return /^\[TigerBot moderator:(\d{17,20})(?: proof:([a-f0-9]{32}))?(?: request:(\d{17,20}))?\] /.exec(entry.reason || '');
}

function durationText(ms) {
  let remaining = Math.max(1, Math.round(ms / 1000));
  const parts = [];
  for (const [unit, seconds] of [['d', 86400], ['h', 3600], ['m', 60], ['s', 1]]) {
    const amount = Math.floor(remaining / seconds);
    if (amount) parts.push(`${amount}${unit}`);
    remaining %= seconds;
  }
  return parts.join(' ');
}

function mention(id) {
  return id ? `<@${id}> (\`${id}\`)` : 'Unknown';
}

function timeLabel(ms) {
  return `<t:${Math.floor(ms / 1000)}:F> (<t:${Math.floor(ms / 1000)}:R>)`;
}

export function buildModerationEmbed(entry, botId, executor = entry.executor) {
  const action = classifyModerationEntry(entry);
  if (!action) return null;

  const at = entryTime(entry);
  const targetId = entry.targetId ?? entry.target?.id ?? entry.target?.user?.id;
  const executorId = entry.executorId ?? executor?.id;
  let reason = entry.reason || 'No reason provided';
  const ownBot = executorId != null && executorId === botId;
  const match = ownModerationMarker(entry, botId, executor);
  if (match) {
    reason = reason.slice(match[0].length) || 'No reason provided';
    // Older ban requests stored their request ID in the message text rather
    // than the private audit marker. Keep the public ban log clean on recovery.
    if (action.type === 'ban' && !match[3]) reason = reason.replace(/^\[Ban request \d{17,20}\] /, '') || 'No reason provided';
  }
  const viaBot = ownBot || executor?.bot === true;
  const fields = [
    { name: 'User', value: mention(targetId), inline: true },
    { name: 'Moderator / executor', value: match ? mention(match[1]) : viaBot ? `${mention(executorId)} • moderator unverified` : mention(executorId), inline: true },
    { name: 'Reason', value: reason.slice(0, 1024), inline: false },
    { name: 'Duration', value: action.type === 'timeout' ? durationText(action.endsAt - at) :
      action.type === 'ban' ? 'Until unbanned' :
      'Immediate', inline: true },
    { name: 'Action time', value: timeLabel(at), inline: true },
  ];
  if (action.endsAt) fields.push({ name: 'Timeout ends', value: timeLabel(action.endsAt), inline: false });

  return { title: action.title, color: action.color, fields,
    timestamp: new Date(at).toISOString(), footer: { text: `TigerBot • Audit ID: ${entry.id}` } };
}

export class ModerationAuditLogger {
  constructor(logger = console, startedAt = STARTED_AT) {
    this.logger = logger;
    this.startedAt = startedAt;
    this.states = new Map();
    this.queues = new Map();
    this.timer = null;
  }

  isTargetGuild(guild) {
    return Object.values(MODERATION_LOG_CHANNELS).some(id => guild.channels.cache.has(id));
  }

  key(guild) {
    return `moderation_dedicated_audit_v1_${guild.id}`;
  }

  async state(guild) {
    if (!this.states.has(guild.id)) {
      const stored = await guild.client.db.get(this.key(guild));
      const state = stored ?? { startAt: this.startedAt, checkedAt: this.startedAt, seen: [] };
      if (!stored) await this.save(guild, state);
      this.states.set(guild.id, state);
    }
    return this.states.get(guild.id);
  }

  async save(guild, state) {
    return guild.client.db.set(this.key(guild), state);
  }

  // Serialize live entries and reconciliation for each guild, so the same audit ID
  // cannot be delivered twice by concurrent Gateway and REST handlers.
  enqueue(guild, work) {
    const previous = this.queues.get(guild.id) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(work);
    this.queues.set(guild.id, next);
    next.catch(error => this.logger.error(`Dedicated moderation log (${guild.id}):`, error))
      .finally(() => { if (this.queues.get(guild.id) === next) this.queues.delete(guild.id); });
    return next;
  }

  async deliver(guild, state, entry) {
    const action = classifyModerationEntry(entry);
    if (!action || entryTime(entry) < Math.max(state.startAt, state.checkedAt - OVERLAP_MS) ||
        state.seen.some(item => item.id === entry.id)) return;

    const actor = ownModerationMarker(entry, guild.client.user.id)?.[1] || entry.executorId || entry.executor?.id;
    // TigerBot commands have their own case records. Keep direct Discord actions
    // under the audit ID so retries cannot create a second history entry.
    const userId = entry.targetId ?? entry.target?.id ?? entry.target?.user?.id;
    if (userId && !ownModerationMarker(entry, guild.client.user.id)) {
      try {
        await guild.client.db.set(`member_audit_${guild.id}_${userId}_${entry.id}`, {
          auditId: entry.id, action: action.title, targetUserId: userId, moderatorId: actor, reason: entry.reason,
          createdAt: entryTime(entry), endsAt: action.endsAt,
        });
      } catch (error) {
        this.logger.error('Could not store member audit history:', error);
      }
    }
    await guild.client.teamStats?.record(guild, actor, action.type, entry.id);
    const channelId = MODERATION_LOG_CHANNELS[action.type];
    const channel = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId);
    if (!channel?.isTextBased() || typeof channel.send !== 'function' || channel.guildId !== guild.id) {
      throw new Error(`Missing or invalid ${action.type} log channel ${channelId}`);
    }
    let executor = entry.executor;
    if (!executor && entry.executorId && guild.client.users?.fetch) {
      executor = await guild.client.users.fetch(entry.executorId).catch(() => null);
    }
    const embed = buildModerationEmbed(entry, guild.client.user.id, executor);
    const marker = ownModerationMarker(entry, guild.client.user.id, executor);
    const proofId = ['ban', 'kick'].includes(action.type) ? marker?.[2] : null;
    const proof = proofId ? await loadModerationProof(guild, proofId, {
      action: action.type, targetId: entry.targetId ?? entry.target?.id ?? entry.target?.user?.id,
      moderatorId: marker[1],
    }) : null;
    if (proof && !proof.fileOnly) embed.image = { url: `attachment://${proof.name}` };
    else if (proof?.fileOnly) embed.fields.push({ name: 'Proof', value: `\`${proof.name}\``, inline: false });
    else if (proofId) embed.fields.push({ name: 'Proof', value: 'Attachment unavailable', inline: false });
    // Upload a new attachment, instead of displaying a temporary Discord CDN URL.
    // Keep the existing audit ID / nonce to avoid duplicate log panels.
    await channel.send({ embeds: [embed], ...(proof ? { files: [{ attachment: proof.attachment, name: proof.name }] } : {}),
      allowedMentions: { parse: [] }, nonce: entry.id, enforceNonce: true });
    state.seen.push({ id: entry.id, at: entryTime(entry) });
    const saved = await this.save(guild, state);
    if (proof && saved !== false) {
      try { await deleteModerationProof(guild, proofId); }
      catch (error) { this.logger.error('Could not clean up delivered moderation proof:', error); }
    }
  }

  handleEntry(entry, guild) {
    if (!this.isTargetGuild(guild) || !classifyModerationEntry(entry)) return Promise.resolve();
    return this.enqueue(guild, async () => this.deliver(guild, await this.state(guild), entry));
  }

  reconcile(guild) {
    if (!this.isTargetGuild(guild)) return Promise.resolve();
    return this.enqueue(guild, async () => {
      const scanStarted = Date.now();
      const state = await this.state(guild);
      const cutoff = Math.max(state.startAt, state.checkedAt - OVERLAP_MS);
      const entries = [];
      let before;
      // Page backwards until the durable checkpoint. This also recovers actions
      // missed during a reconnect or downtime, within Discord's audit retention.
      while (true) {
        const page = await guild.fetchAuditLogs({ limit: 100, ...(before ? { before } : {}) });
        const items = [...page.entries.values()].sort((a, b) => BigInt(a.id) > BigInt(b.id) ? -1 : 1);
        if (!items.length) break;
        for (const entry of items) {
          if (entryTime(entry) >= cutoff && classifyModerationEntry(entry)) entries.push(entry);
        }
        const oldest = items.at(-1);
        if (items.length < 100 || entryTime(oldest) < cutoff) break;
        before = oldest.id;
      }

      entries.reverse();
      let failed = false;
      for (const entry of entries) {
        try {
          await this.deliver(guild, state, entry);
        } catch (error) {
          failed = true;
          this.logger.error(`Could not deliver moderation audit ${entry.id}; will retry:`, error);
        }
      }
      // Never advance past undelivered entries. Keep a short overlap for delayed
      // audit entries; the persisted ID list prevents reposting those entries.
      if (!failed) {
        const updated = {
          ...state, checkedAt: scanStarted,
          seen: state.seen.filter(item => item.at >= Math.max(state.startAt, scanStarted - OVERLAP_MS)),
        };
        await this.save(guild, updated);
        this.states.set(guild.id, updated);
      }
    });
  }

  start(client) {
    if (this.timer) return;
    const scan = async () => {
      try {
        for (const guild of client.guilds.cache.values()) {
          if (guild.available && this.isTargetGuild(guild)) {
            await this.reconcile(guild).catch(() => {});
          }
        }
      } finally {
        this.timer = setTimeout(scan, POLL_MS);
        this.timer.unref?.();
      }
    };
    this.timer = setTimeout(scan, 0);
    this.timer.unref?.();
  }
}
