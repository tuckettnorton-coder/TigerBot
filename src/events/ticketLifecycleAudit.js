import { Events } from 'discord.js';
import { ticketLifecycleLogger } from '../services/tickets/ticketLifecycleLogger.js';

export default {
  name: Events.GuildAuditLogEntryCreate,
  once: false,
  async execute(entry, guild) {
    await ticketLifecycleLogger.audit(entry, guild);
  },
};
