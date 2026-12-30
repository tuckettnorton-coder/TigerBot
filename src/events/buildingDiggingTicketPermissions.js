import { ChannelType, OverwriteType, Routes } from 'discord.js';
import {
  TICKET_TYPES, STAFF_PING_ID, BUILDER_TICKET_STAFF_ROLE_ID,
  STAFF_TICKET_RANKS, BUILDER_TICKET_RANKS,
} from '../config/ticketTypes.js';
import { getTicketFromChannel } from '../services/ticketService.js';
import { logger } from '../utils/logger.js';

const replacements = [
  [STAFF_PING_ID, STAFF_TICKET_RANKS],
  [BUILDER_TICKET_STAFF_ROLE_ID, BUILDER_TICKET_RANKS],
];

function ticketDefinition(channel) {
  if (channel.type !== ChannelType.GuildText) return null;
  const topic = channel.topic || '';
  const tag = topic.match(/\| Ticket service:\s*([a-z_]+)(?:\s|$)/)?.[1];
  if (tag) return /^Ticket owner:\s*\d{17,20}\b/.test(topic) ? TICKET_TYPES[tag] : null;
  const definition = TICKET_TYPES[getTicketFromChannel(channel)?.typeId];
  if (!definition || (!channel.parentId && !channel.parent)) return null;
  if (definition.categoryId && channel.parentId === definition.categoryId) return definition;
  const category = channel.parent?.name?.toLowerCase();
  return category === definition.categoryName.toLowerCase() || category === 'shulker service' ? definition : null;
}

export async function migrateTicketRoles(client, log = logger) {
  let updated = 0, errors = 0;
  for (const guild of client.guilds.cache.values()) {
    if (!replacements.some(([id]) => guild.roles.cache.has(id))) continue;
    try {
      await guild.channels.fetch();
    } catch (error) {
      errors++;
      log.warn(`Could not fetch tickets in ${guild.id}: ${error.message}`);
      continue;
    }
    for (const channel of guild.channels.cache.values()) {
      const cache = channel.permissionOverwrites?.cache;
      if (!replacements.some(([id]) => cache?.has(id))) continue;
      const definition = ticketDefinition(channel);
      if (!definition) continue;
      for (const [source, ranks] of replacements) {
        // Already restricted services have their own reconciler. Never expand them.
        if (!ranks.every(id => definition.accessRoles?.includes(id))) continue;
        const old = cache.get(source);
        if (old?.type !== OverwriteType.Role || !old.allow.bitfield) continue;
        const reason = 'TigerBot: move ticket access from notification role to ranks';
        try {
          const missing = ranks.filter(id => !guild.roles.cache.has(id));
          if (missing.length) throw new Error('Missing ranks ' + missing.join(', '));
          for (const id of ranks) {
            const current = cache.get(id);
            if (current?.allow.bitfield === old.allow.bitfield && current.deny.bitfield === old.deny.bitfield) continue;
            // PUT one role at a time to preserve users and unrelated overwrites.
            await client.rest.put(Routes.channelPermission(channel.id, id), {
              body: { type: OverwriteType.Role, allow: String(old.allow.bitfield), deny: String(old.deny.bitfield) },
              reason,
            });
          }
          // Leave the source in place on failure so the next startup can retry.
          await channel.permissionOverwrites.delete(source, reason);
          updated++;
        } catch (error) {
          errors++;
          log.warn(`Ticket ${channel.id}, role ${source} migration failed: ${error.message}`);
        }
      }
    }
  }
  log.info(`Ticket permissions: migrated ${updated} team overwrites, ${errors} errors.`);
  return { updated, errors };
}

export default {
  name: 'clientReady',
  once: true,
  async execute(client) {
    await migrateTicketRoles(client);
  },
};
