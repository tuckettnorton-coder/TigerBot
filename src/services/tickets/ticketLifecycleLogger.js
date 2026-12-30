import { createHash } from 'node:crypto';
import { TICKET_TYPES } from '../../config/ticketTypes.js';
import { getTicketKey } from '../../utils/database/keys.js';

export const TICKET_LIFECYCLE_LOG_CHANNEL_ID = '1584350387278979253';
export const TICKET_LIFECYCLE_REASON_PREFIX = '[TigerBot lifecycle]';
const styles = {
  open: { title: '🎫 Ticket Created', color: 0x57f287, actor: 'Created by' },
  close: { title: '🔒 Ticket Closed', color: 0xed4245, actor: 'Closed by' },
  rename: { title: '✏️ Ticket Renamed', color: 0xfee75c, actor: 'Renamed by' },
};

function typeFromOriginalName(name) {
  return [
    ['building-', 'building_services'], ['digging-', 'digging_services'],
    ['regear-', 'shulker_service'], ['shulker-', 'shulker_service'],
    ['bot-support-', 'bot_support'], ['custom-bot-', 'custom_bot'],
    ['support-', 'support'], ['mm-', 'middleman'], ['sponsor-', 'sponsor_giveaway'],
    ['clip-farm-', 'clip_farm_request'],
  ].find(([prefix]) => String(name || '').startsWith(prefix))?.[1];
}

export function inferTicketMetadata(channel, stored, legacy, details = {}) {
  const topic = String(channel.topic || '');
  const topicOwner = topic.match(/^Ticket owner:\s*(\d{17,20})\b/)?.[1];
  if (!stored && !legacy?.userId && !topicOwner && !details.ownerId) return null;

  const originalName = stored?.originalName || topic.match(/This is the start of the #(.+?) private channel\./)?.[1] || channel.name;
  const section = details.section || stored?.section || channel.parent?.name || 'Unknown section';
  const typeId = details.typeId || stored?.typeId ||
    topic.match(/\| Ticket service:\s*([a-z_]+)/)?.[1] ||
    typeFromOriginalName(originalName) ||
    Object.entries(TICKET_TYPES).find(([, definition]) => definition.categoryId &&
      definition.categoryId === channel.parentId)?.[0] ||
    Object.entries(TICKET_TYPES).find(([, definition]) =>
      definition.categoryName.toLowerCase() === section.toLowerCase())?.[0] || null;
  const type = TICKET_TYPES[typeId];
  // Building/Digging historically share a category. If a pre-update ticket has
  // neither its original prefix nor its service ID, do not guess which one.
  const ambiguous = !details.typeId && !stored?.typeId && !typeFromOriginalName(originalName) &&
    !topic.includes('| Ticket service:') &&
    Object.values(TICKET_TYPES).filter(def => def.categoryName.toLowerCase() === section.toLowerCase()).length > 1;
  return {
    ticketId: channel.id,
    ownerId: details.ownerId || stored?.ownerId || topicOwner || legacy?.userId,
    typeId: ambiguous ? null : typeId,
    service: details.service || stored?.service || (!ambiguous && type?.label) || section,
    section: details.section || stored?.section || type?.categoryName || section,
    code: details.code || stored?.code || originalName?.match(/-(\d+)$/)?.[1] || null,
    originalName,
    name: channel.name || stored?.name || originalName || 'Unknown',
    status: details.status || stored?.status || (legacy?.status === 'closed' || legacy?.status === 'deleted' ? 'closed' : 'open'),
    openingReason: details.openingReason || stored?.openingReason || null,
    changes: stored?.changes || [],
    createdAt: stored?.createdAt || channel.createdTimestamp || null,
  };
}

function userLabel(id) { return id ? `<@${id}> (\`${id}\`)` : 'Unknown'; }
function nameLabel(name) { return `#${String(name || 'Unknown').slice(0, 100)}`; }

export function buildTicketLifecycleEmbed(event) {
  const style = styles[event.type];
  const fields = [
    { name: 'Service', value: event.service, inline: true },
    { name: 'Section', value: event.section, inline: true },
    { name: 'Ticket owner', value: userLabel(event.ownerId), inline: false },
    { name: style.actor, value: userLabel(event.actorId), inline: false },
  ];
  if (event.code) fields.push({ name: 'Ticket code', value: String(event.code), inline: true });
  if (event.type === 'rename') {
    fields.push({ name: 'Old name', value: nameLabel(event.oldName), inline: true },
      { name: 'New name', value: nameLabel(event.newName), inline: true });
  } else {
    fields.push({ name: 'Ticket', value: event.type === 'open' ? `<#${event.ticketId}> (\`${nameLabel(event.name)}\`)` : nameLabel(event.name), inline: false });
  }
  if (event.reason) fields.push({ name: 'Reason / source', value: String(event.reason).slice(0, 1024), inline: false });
  if (event.type === 'close' && event.createdAt) {
    const minutes = Math.max(0, Math.floor((event.at - event.createdAt) / 60000));
    fields.push({ name: 'Time open', value: minutes < 1 ? 'Less than 1 minute' : `${minutes} minute${minutes === 1 ? '' : 's'}`, inline: true });
  }
  return { title: style.title, color: style.color, fields,
    timestamp: new Date(event.at).toISOString(), footer: { text: `Ticket ID: ${event.ticketId}` } };
}

export class TicketLifecycleLogger {
  constructor(logger = console) {
    this.logger = logger;
    this.queues = new Map();
    this.timer = null;
  }

  targetGuild(guild) {
    return guild?.channels?.cache?.has(TICKET_LIFECYCLE_LOG_CHANNEL_ID);
  }

  metaKey(guild, id) { return `ticket_lifecycle_meta_${guild.id}_${id}`; }
  outboxKey(guild) { return `ticket_lifecycle_outbox_${guild.id}`; }

  async snapshot(channel, details = {}) {
    if (!this.targetGuild(channel.guild) || channel.type !== 0) return null;
    const db = channel.guild.client.db;
    const key = this.metaKey(channel.guild, channel.id);
    const stored = await db.get(key);
    const legacy = stored || details.ownerId ? null : await db.get(getTicketKey(channel.guild.id, channel.id));
    const metadata = inferTicketMetadata(channel, stored, legacy, details);
    if (metadata) await db.set(key, metadata);
    return metadata;
  }

  async capture(channel, details = {}) {
    if (!this.targetGuild(channel.guild) || channel.type !== 0) return null;
    try { return await this.including(channel.guild, () => this.snapshot(channel, details)); }
    catch (error) {
      this.logger.error('Ticket lifecycle metadata error:', error);
      return inferTicketMetadata(channel, null, null, details);
    }
  }

  including(guild, job) {
    const previous = this.queues.get(guild.id) || Promise.resolve();
    const next = previous.catch(() => {}).then(job);
    this.queues.set(guild.id, next);
    return next.finally(() => {
      if (this.queues.get(guild.id) === next) this.queues.delete(guild.id);
    });
  }

  async outbox(guild) {
    return await guild.client.db.get(this.outboxKey(guild)) || { pending: [], sent: [] };
  }

  async flush(guild) {
    if (!this.targetGuild(guild)) return;
    await this.including(guild, async () => {
      const db = guild.client.db;
      const state = await this.outbox(guild);
      if (!state.pending.length) return;
      const channel = guild.channels.cache.get(TICKET_LIFECYCLE_LOG_CHANNEL_ID);
      if (!channel?.isTextBased() || typeof channel.send !== 'function' || channel.guildId !== guild.id) {
        throw new Error('Ticket lifecycle log channel missing or not sendable.');
      }
      while (state.pending.length) {
        const event = state.pending[0];
        const nonce = createHash('sha256').update(event.id).digest('hex').slice(0, 24);
        await channel.send({ embeds: [buildTicketLifecycleEmbed(event)], allowedMentions: { parse: [] }, nonce, enforceNonce: true });
        state.pending.shift();
        state.sent.push(event.id);
        state.sent = state.sent.slice(-2000);
        await db.set(this.outboxKey(guild), state);
      }
    }).catch(error => this.logger.error('Ticket lifecycle log delivery failed; will retry:', error));
  }

  async record(guild, metadata, data) {
    if (!this.targetGuild(guild) || !metadata || !styles[data.type]) return;
    try {
      await this.including(guild, async () => {
        const db = guild.client.db;
        const state = await this.outbox(guild);
        const current = await db.get(this.metaKey(guild, metadata.ticketId)) || metadata;
        const at = data.at || Date.now();
        const id = data.id || `${metadata.ticketId}:${data.type}:${at}`;
        if (state.sent.includes(id) || state.pending.some(event => event.id === id)) return;
        if (data.type === 'close' && current.status === 'closed') return;
        if (data.type === 'rename' && (!data.oldName || !data.newName || data.oldName === data.newName)) return;
        const event = { ...current, ...data, id, at };
        if (data.type === 'rename' || data.type === 'close') {
          await guild.client.teamStats?.record(guild, data.actorId, data.type, current.ticketId, current);
        }
        state.pending.push(event);
        await db.set(this.outboxKey(guild), state);
        const next = { ...current };
        if (data.type === 'close' || data.type === 'rename') {
          const { type, actorId, reason, oldName, newName } = data;
          next.changes = [...(current.changes || []), { type, actorId, reason, oldName, newName, at }];
        }
        if (data.type === 'rename') next.name = data.newName;
        if (data.type === 'close') { next.name = data.name || current.name; next.status = 'closed'; }
        await db.set(this.metaKey(guild, metadata.ticketId), next);
      });
      // Do not delay the user's ticket interaction on Discord log channel latency.
      void this.flush(guild);
    } catch (error) {
      this.logger.error('Could not queue ticket lifecycle log:', error);
    }
  }

  async created(channel, details) {
    if (!this.targetGuild(channel.guild)) return;
    const metadata = await this.capture(channel, { ...details, status: 'open' });
    await this.record(channel.guild, metadata, { type: 'open', actorId: details.ownerId,
      id: `${channel.id}:open`, at: channel.createdTimestamp || Date.now() });
  }

  async closed(channel, metadata, actorId, reason) {
    await this.record(channel.guild, metadata, { type: 'close', actorId, reason, name: channel.name });
  }

  async renamed(channel, metadata, actorId, oldName, newName, reason) {
    await this.record(channel.guild, metadata, { type: 'rename', actorId, oldName, newName, reason });
  }

  async reopened(channel) {
    await this.capture(channel, { status: 'open' });
  }

  // Native Discord channel edits/deletions are read from the authoritative audit
  // event rather than guessing from another person's most recent channel edit.
  async audit(entry, guild) {
    if (!this.targetGuild(guild) || ![11, 12].includes(entry.action)) return;
    const executorId = entry.executorId || entry.executor?.id;
    if (executorId === guild.client.user.id && entry.reason?.startsWith(TICKET_LIFECYCLE_REASON_PREFIX)) return;
    const ticketId = entry.targetId || entry.target?.id;
    if (!ticketId || ticketId === TICKET_LIFECYCLE_LOG_CHANNEL_ID) return;
    const changedName = entry.changes?.find(change => change.key === 'name');
    if (entry.action === 11 && (!changedName?.old || !changedName?.new || changedName.old === changedName.new)) return;
    try {
      const channel = guild.channels.cache.get(ticketId);
      let metadata = await guild.client.db.get(this.metaKey(guild, ticketId));
      if (!metadata && channel) metadata = await this.capture(channel);
      if (!metadata && entry.action === 12) {
        // A deletion can arrive before the startup metadata scan reaches the
        // ticket. Recover from Discord's previous channel values or the legacy
        // ticket record, never from an ordinary channel name alone.
        const old = key => entry.changes?.find(change => change.key === key)?.old;
        const parentId = old('parent_id') || entry.target?.parentId;
        const candidate = {
          id: ticketId, guild, type: old('type') ?? entry.target?.type ?? 0,
          name: changedName?.old || entry.target?.name,
          topic: old('topic') || entry.target?.topic,
          parentId, parent: guild.channels.cache.get(parentId),
          createdTimestamp: entry.target?.createdTimestamp,
        };
        if (candidate.type === 0) metadata = await this.capture(candidate);
      }
      if (!metadata) return;
      const data = {
        id: `audit:${entry.id}`, at: entry.createdTimestamp || Date.now(),
        actorId: executorId, reason: entry.reason || 'Discord channel audit log',
      };
      if (entry.action === 11) await this.record(guild, metadata, { ...data, type: 'rename', oldName: changedName.old, newName: changedName.new });
      else await this.record(guild, metadata, { ...data, type: 'close', name: changedName?.old || metadata.name });
    } catch (error) { this.logger.error('Ticket audit log error:', error); }
  }

  start(client) {
    if (this.timer) return;
    const tick = async () => {
      try {
        for (const guild of client.guilds.cache.values()) {
          if (!guild.available || !this.targetGuild(guild)) continue;
          await this.flush(guild);
        }
      } finally {
        this.timer = setTimeout(tick, 30_000);
        this.timer.unref?.();
      }
    };
    this.timer = setTimeout(tick, 0);
    this.timer.unref?.();
    // Snapshot existing tickets for native rename/delete events without
    // generating fake "created" messages on startup.
    for (const guild of client.guilds.cache.values()) {
      if (!this.targetGuild(guild)) continue;
      void (async () => {
        for (const channel of guild.channels.cache.values()) {
          if (channel.type === 0) await this.capture(channel);
        }
      })().catch(error => this.logger.error('Ticket metadata startup scan failed:', error));
    }
  }
}

export const ticketLifecycleLogger = new TicketLifecycleLogger();
