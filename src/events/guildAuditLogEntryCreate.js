import { Events } from 'discord.js';
import { logger } from '../utils/logger.js';
import { ModerationAuditLogger } from '../services/moderation/moderationAuditLogger.js';

export const moderationAuditLogger = new ModerationAuditLogger(logger);

export default {
  name: Events.GuildAuditLogEntryCreate,
  once: false,
  async execute(entry, guild) {
    await moderationAuditLogger.handleEntry(entry, guild);
  },
};
