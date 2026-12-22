import { ChannelType, OverwriteType, PermissionFlagsBits } from 'discord.js';
import { MARKET_TICKET_STAFF_ROLE_IDS, TICKET_TYPES } from '../config/ticketTypes.js';
import { getTicketFromChannel, resolveTicketAccessRoles, resolveRoles } from '../services/ticketService.js';
import { logger } from '../utils/logger.js';

const STAFF_TEAM = '1513634231480483991';
const JUNIOR_HELPER = '1536860897509900389';
const RESTRICTED_SERVICES = new Set(['buying_selling_spawners', 'middleman', 'report_staff']);
const STAFF_GRANTS = Object.freeze({
  ViewChannel: true,
  SendMessages: true,
  ReadMessageHistory: true,
  AttachFiles: true,
  EmbedLinks: true,
  UseApplicationCommands: true,
});

function getRestrictedService(channel) {
  if (channel.type !== ChannelType.GuildText) return null;
  const topic = String(channel.topic || '');
  const explicitType = topic.match(/\| Ticket service:\s*([a-z_]+)(?:\s|$)/)?.[1];
  if (explicitType) {
    return RESTRICTED_SERVICES.has(explicitType) && /^Ticket owner:\s*\d{17,20}\b/.test(topic) ? explicitType : null;
  }
  // Recognize older tickets, but never change unrelated channels.
  const typeId = getTicketFromChannel(channel)?.typeId;
  if (!RESTRICTED_SERVICES.has(typeId)) return null;
  return channel.parent?.name?.toLowerCase() === TICKET_TYPES[typeId].categoryName.toLowerCase() ? typeId : null;
}

export async function reconcileRestrictedTickets(client, log = logger) {
  let granted = 0, removed = 0, errors = 0;
  const required = Object.keys(STAFF_GRANTS).map(name => PermissionFlagsBits[name]);

  for (const guild of client.guilds.cache.values()) {
    if (![STAFF_TEAM, ...MARKET_TICKET_STAFF_ROLE_IDS].some(id => guild.roles.cache.has(id))) continue;
    try {
      await guild.channels.fetch();
    } catch (error) {
      errors++;
      log.warn(`Could not fetch restricted tickets in guild ${guild.id}: ${error.message}`);
      continue;
    }

    for (const channel of guild.channels.cache.values()) {
      const service = getRestrictedService(channel);
      if (!service) continue;
      const definition = TICKET_TYPES[service];
      const allowed = new Set(resolveTicketAccessRoles(guild, definition).map(role => role.id));

      // Existing spawner Staff Team removal is already handled by
      // reconcileSpawnerTicketPermissions. Never race that role overwrite.
      const remove = service === 'middleman'
        ? [STAFF_TEAM, JUNIOR_HELPER, ...resolveRoles(guild, ['Buyer/Seller']).map(role => role.id)]
        : service === 'report_staff' ? [STAFF_TEAM] : [];

      for (const id of new Set(remove)) {
        if (allowed.has(id)) continue;
        const overwrite = channel.permissionOverwrites?.cache.get(id);
        if (!overwrite || overwrite.type !== OverwriteType.Role || overwrite.allow?.bitfield === 0n) continue;
        try {
          await channel.permissionOverwrites.delete(id, 'TigerBot: updated restricted ticket role access');
          removed++;
        } catch (error) {
          errors++;
          log.warn(`Could not remove role ${id} from ticket ${channel.id}: ${error.message}`);
        }
      }

      // Report Staff keeps its existing administrator/manager access unchanged.
      if (service === 'report_staff') continue;

      for (const id of MARKET_TICKET_STAFF_ROLE_IDS) {
        if (!allowed.has(id)) continue;
        const overwrite = channel.permissionOverwrites?.cache.get(id);
        if (overwrite?.type === OverwriteType.Role && required.every(flag => overwrite.allow.has(flag))) continue;
        try {
          await channel.permissionOverwrites.edit(id, STAFF_GRANTS, {
            reason: 'TigerBot: updated trade and middleman ticket staff access',
          });
          granted++;
        } catch (error) {
          errors++;
          log.warn(`Could not grant role ${id} access to ticket ${channel.id}: ${error.message}`);
        }
      }
    }
  }

  log.info(`Restricted ticket permissions: ${granted} role grants, ${removed} old role grants removed, ${errors} errors.`);
  return { granted, removed, errors };
}

export default {
  name: 'clientReady',
  once: true,
  async execute(client) {
    await reconcileRestrictedTickets(client);
  },
};
