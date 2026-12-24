import { createHash } from 'node:crypto';
import { getWarningResetCutoff } from './warningReset.js';

export const WARNING_LOG_CHANNEL_ID = '1584352463417512147';

function userLabel(id) {
  return id ? `<@${id}> (\`${id}\`)` : 'Unknown';
}

export function toWarningAuditEvent(event, caseId) {
  // Viewing, deleting or clearing warnings is not a new punishment.
  if (event.action !== 'User Warned' || event.metadata?.automatic === true) return null;
  const metadata = event.metadata || {};
  const userId = metadata.userId || event.target?.match(/\((\d+)\)$/)?.[1];
  const moderatorId = metadata.moderatorId || event.executor?.match(/\((\d+)\)$/)?.[1];
  if (!userId || !moderatorId) return null;
  const warningId = metadata.warningId ?? null;
  return {
    id: warningId !== null ? `warning:${userId}:${warningId}` : `case:${caseId}`,
    userId, moderatorId, reason: event.reason || 'No reason provided',
    warningId, caseId, totalCount: metadata.totalWarns ?? metadata.warningNumber ?? null,
    dmStatus: metadata.dmStatus || 'Not recorded',
    timestamp: metadata.timestamp || Date.now(),
  };
}

export function buildWarningAuditEmbed(warning) {
  const sec = Math.floor(warning.timestamp / 1000);
  const reason = String(warning.reason || 'No reason provided');
  const description = '**Reason:**\n' + (reason.length > 4080 ? reason.slice(0, 4079) + '…' : reason);
  return {
    title: '⚠️ Member Warned',
    color: 0xfee75c,
    description,
    fields: [
      { name: 'User', value: userLabel(warning.userId), inline: true },
      { name: 'Moderator', value: userLabel(warning.moderatorId), inline: true },
      { name: 'Total active warnings', value: warning.totalCount == null ? 'Not recorded' : String(warning.totalCount), inline: true },
      { name: 'DM notification', value: warning.dmStatus, inline: true },
      { name: 'Action time', value: `<t:${sec}:F> (<t:${sec}:R>)`, inline: false },
    ],
    footer: { text: `TigerBot • Case #${warning.caseId}${warning.warningId === null ? '' : ` • Warning ID: ${warning.warningId}`}` },
    timestamp: new Date(warning.timestamp).toISOString(),
  };
}

export class WarningAuditLogger {
  constructor(logger = console) {
    this.logger = logger;
    this.queues = new Map();
    this.timer = null;
  }

  isTargetGuild(guild) {
    return Boolean(guild?.channels?.cache?.has(WARNING_LOG_CHANNEL_ID));
  }

  key(guild) { return `moderation_warning_outbox_v1_${guild.id}`; }

  async state(guild) {
    return await guild.client.db.get(this.key(guild)) || { pending: [], sent: [] };
  }

  queue(guild, work) {
    const previous = this.queues.get(guild.id) || Promise.resolve();
    const next = previous.catch(() => {}).then(work);
    this.queues.set(guild.id, next);
    return next.finally(() => {
      if (this.queues.get(guild.id) === next) this.queues.delete(guild.id);
    });
  }

  async record(guild, event, caseId) {
    const warning = toWarningAuditEvent(event, caseId);
    if (!this.isTargetGuild(guild) || !warning) return false;
    try {
      await this.queue(guild, async () => {
        const state = await this.state(guild);
        if (state.sent.includes(warning.id) || state.pending.some(item => item.id === warning.id)) return;
        await guild.client.teamStats?.record(guild, warning.moderatorId, 'warn', warning.id);
        state.pending.push(warning);
        await guild.client.db.set(this.key(guild), state);
      });
      // Persist first, then send independently of the private warning DM and reply.
      void this.flush(guild);
      return true;
    } catch (error) {
      this.logger.error('Could not queue dedicated warning log:', error);
      return false;
    }
  }

  async flush(guild) {
    if (!this.isTargetGuild(guild)) return;
    await this.queue(guild, async () => {
      const state = await this.state(guild);
      if (!state.pending.length) return;
      // Never deliver a queued warning from before the one-time reset.
      const cutoff = await getWarningResetCutoff(guild.client.db, guild.id);
      if (cutoff !== null) {
        const remaining = state.pending.filter(warning => Number(warning.timestamp) >= cutoff);
        if (remaining.length !== state.pending.length) {
          state.pending = remaining;
          await guild.client.db.set(this.key(guild), state);
        }
      }
      if (!state.pending.length) return;
      const channel = guild.channels.cache.get(WARNING_LOG_CHANNEL_ID);
      if (!channel?.isTextBased() || typeof channel.send !== 'function' || channel.guildId !== guild.id) {
        throw new Error('Dedicated warning log channel is not sendable.');
      }
      while (state.pending.length) {
        const warning = state.pending[0];
        const nonce = createHash('sha256').update(warning.id).digest('hex').slice(0, 24);
        await channel.send({
          embeds: [buildWarningAuditEmbed(warning)], allowedMentions: { parse: [] },
          nonce, enforceNonce: true,
        });
        state.pending.shift();
        state.sent.push(warning.id);
        state.sent = state.sent.slice(-2000);
        await guild.client.db.set(this.key(guild), state);
      }
    }).catch(error => this.logger.error('Dedicated warning log delivery failed; will retry:', error));
  }

  start(client) {
    if (this.timer) return;
    const tick = async () => {
      try {
        for (const guild of client.guilds.cache.values()) {
          if (guild.available && this.isTargetGuild(guild)) await this.flush(guild);
        }
      } finally {
        this.timer = setTimeout(tick, 30_000);
        this.timer.unref?.();
      }
    };
    this.timer = setTimeout(tick, 0);
    this.timer.unref?.();
  }
}

export const warningAuditLogger = new WarningAuditLogger();
