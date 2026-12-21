import { Events } from "discord.js";
import { logger, startupLog } from "../utils/logger.js";
import config from "../config/application.js";
import { reconcileTicketPanels, reconcileVerificationPanels } from "../services/panelHealthService.js";
import { initRiffyAfterReady } from "../services/music/riffySetup.js";
import { moderationAuditLogger } from "./guildAuditLogEntryCreate.js";
import { ticketLifecycleLogger } from "../services/tickets/ticketLifecycleLogger.js";
import { warningAuditLogger } from "../services/moderation/warningAuditLogger.js";
import { sponsorService } from "../services/sponsorService.js";
import { allowedRoleService } from "../services/allowedRoleService.js";
import { absenceService } from "../services/absenceService.js";
import { migrateBuildingBuilderRole } from "../commands/Utility/building-update.js";

export default {
  name: Events.ClientReady,
  once: true,

  async execute(client) {
    try {
      moderationAuditLogger.start(client);
      ticketLifecycleLogger.start(client);
      warningAuditLogger.start(client);
      sponsorService.start(client);
      allowedRoleService.start(client);
      absenceService.start(client);
      client.user.setPresence(config.bot.presence);

      startupLog(`Ready! Logged in as ${client.user.tag}`);
      startupLog(`Serving ${client.guilds.cache.size} guild(s)`);
      startupLog(`Loaded ${client.commands.size} commands`);

      if (client.config?.features?.music) {
        initRiffyAfterReady(client);
      }

      const ticketPanelSummary = await reconcileTicketPanels(client);
      startupLog(
        `Ticket panel health: scanned ${ticketPanelSummary.scannedGuilds} guilds, healthy ${ticketPanelSummary.healthyPanels}, deleted ${ticketPanelSummary.deletedPanels}, missing channel ${ticketPanelSummary.missingChannels}, recovered ${ticketPanelSummary.recoveredIds}, errors ${ticketPanelSummary.errors}`
      );

      const verificationPanelSummary = await reconcileVerificationPanels(client);
      startupLog(
        `Verification panel health: scanned ${verificationPanelSummary.scannedGuilds} guilds, healthy ${verificationPanelSummary.healthyPanels}, deleted ${verificationPanelSummary.deletedPanels}, missing channel ${verificationPanelSummary.missingChannels}, recovered ${verificationPanelSummary.recoveredIds}, errors ${verificationPanelSummary.errors}`
      );

      try {
        if (await migrateBuildingBuilderRole(client)) startupLog('Updated the Builder/Digger role in the Building Services post.');
      } catch (error) {
        logger.warn('Could not update the Builder/Digger role in the Building Services post:', error);
      }

      // Level-role reconciliation was removed with the leveling feature. Do not call
      // reconcileLevelRoles here until a real service is restored.
    } catch (error) {
      logger.error("Error in ready event:", error);
    }
  },
};