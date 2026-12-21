import { Events } from 'discord.js';
import { allowedRoleService } from '../services/allowedRoleService.js';

export default {
  name: Events.GuildAuditLogEntryCreate,
  once: false,
  async execute(entry, guild) { await allowedRoleService.audit(entry, guild); },
};
