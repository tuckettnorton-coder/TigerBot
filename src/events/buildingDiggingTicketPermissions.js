import { ChannelType, OverwriteType, PermissionFlagsBits } from 'discord.js';
import { TICKET_TYPES } from '../config/ticketTypes.js';
import { getTicketFromChannel } from '../services/ticketService.js';
import { logger } from '../utils/logger.js';

const STAFF_TEAM_ROLE_ID = '1513634231480483991';
const SERVICES = new Set(['building_services', 'digging_services']);

// Identical to the role overwrite granted by createTicketChannel.
const TICKET_STAFF_GRANTS = Object.freeze({
  ViewChannel: true,
  SendMessages: true,
  ReadMessageHistory: true,
  AttachFiles: true,
  EmbedLinks: true,
  UseApplicationCommands: true,
});

function getBuildingDiggingService(channel) {
  if (channel.type !== ChannelType.GuildText) return null;
  const topic = String(channel.topic || '');
  const explicitType = topic.match(/\| Ticket service:\s*([a-z_]+)(?:\s|$)/)?.[1];
  if (explicitType) {
    // New tickets carry the service and original owner in their topic.
    return SERVICES.has(explicitType) && /^Ticket owner:\s*\d{17,20}\b/.test(topic) ? explicitType : null;
  }

  // Older tickets may not have a service tag: require a recognizable ticket
  // in the building/digging category before touching its permissions.
  const typeId = getTicketFromChannel(channel)?.typeId;
  if (!SERVICES.has(typeId)) return null;
  return channel.parent?.name?.toLowerCase() === TICKET_TYPES[typeId].categoryName.toLowerCase() ? typeId : null;
}

export async function reconcileBuildingDiggingTickets(client, log = logger) {
  let updated = 0, errors = 0;
  const required = Object.keys(TICKET_STAFF_GRANTS).map(name => PermissionFlagsBits[name]);
  for (const guild of client.guilds.cache.values()) {
    if (!guild.roles.cache.has(STAFF_TEAM_ROLE_ID)) continue;
    try {
      await guild.channels.fetch();
    } catch (error) {
      errors++;
      log.warn(`Could not fetch building/digging tickets in guild ${guild.id}: ${error.message}`);
      continue;
    }

    for (const channel of guild.channels.cache.values()) {
      const service = getBuildingDiggingService(channel);
      if (!service || !TICKET_TYPES[service].accessRoles?.includes(STAFF_TEAM_ROLE_ID)) continue;
      const overwrite = channel.permissionOverwrites?.cache.get(STAFF_TEAM_ROLE_ID);
      if (overwrite?.type === OverwriteType.Role && required.every(flag => overwrite.allow.has(flag))) continue;

      try {
        // Merge the six normal staff grants into this role's overwrite only.
        await channel.permissionOverwrites.edit(STAFF_TEAM_ROLE_ID, TICKET_STAFF_GRANTS, {
          reason: 'TigerBot: Staff Team access for building and digging tickets',
        });
        updated++;
      } catch (error) {
        errors++;
        log.warn(`Could not grant Staff Team access to ticket ${channel.id}: ${error.message}`);
      }
    }
  }
  log.info(`Building/digging ticket permissions: updated ${updated} ticket(s), ${errors} error(s).`);
  return { updated, errors };
}

export default {
  name: 'clientReady',
  once: true,
  async execute(client) {
    await reconcileBuildingDiggingTickets(client);
  },
};
