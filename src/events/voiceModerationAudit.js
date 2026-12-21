import { logger } from '../utils/logger.js';
import { VoiceModerationLogger } from '../services/moderation/voiceModerationLogger.js';

export const voiceModerationLogger = new VoiceModerationLogger({ logger });

export default {
  name: 'guildAuditLogEntryCreate',
  async execute(entry, guild) {
    voiceModerationLogger.handleEntry(entry, guild);
  },
};
