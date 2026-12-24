import { Events } from "discord.js";
import { logger, startupLog } from "../utils/logger.js";
import config from "../config/application.js";
import { reconcileTicketPanels, reconcileVerificationPanels } from "../services/panelHealthService.js";
import { initRiffyAfterReady } from "../services/music/riffySetup.js";
import { moderationAuditLogger } from "./guildAuditLogEntryCreate.js";
import { ticketLifecycleLogger } from "../services/tickets/ticketLifecycleLogger.js";
import { warningAuditLogger, WARNING_LOG_CHANNEL_ID } from "../services/moderation/warningAuditLogger.js";
import { resetGuildWarningsOnce } from "../services/moderation/warningReset.js";
import { sponsorService } from "../services/sponsorService.js";
import { allowedRoleService } from "../services/allowedRoleService.js";
import { absenceService } from "../services/absenceService.js";
import { banRequestService } from "../services/moderation/banRequestService.js";
import { migrateBuildingBuilderRole } from "../commands/Utility/building-update.js";
import { reconcileSpawnerTicketPermissions } from "../services/ticketService.js";
import { restoreCountdowns } from "../handlers/countdownButtons.js";

export default {
  name: Events.ClientReady,
  once: true,

  async execute(client) {
    try {
      moderationAuditLogger.start(client);
      ticketLifecycleLogger.start(client);
      // One-time reset only for Tiger Market, identified by its dedicated warning log channel.
      try {
        const warningChannel = await client.channels.fetch(WARNING_LOG_CHANNEL_ID).catch(() => null);
        if (warningChannel?.guildId) {
          const result = await resetGuildWarningsOnce(client.db, warningChannel.guildId);
          if (result.reset) startupLog('Tiger Market active warnings reset. Historical moderation cases retained.');
        }
      } catch (error) {
        logger.error('Could not reset Tiger Market warnings:', error);
      }
      warningAuditLogger.start(client);
      sponsorService.start(client);
      allowedRoleService.start(client);
      absenceService.start(client);
      banRequestService.start(client);
      void restoreCountdowns(client).catch(error => logger.warn('Initial countdown recovery failed:', error));
      client.user.setPresence(config.bot.presence);

      startupLog(`Ready! Logged in as ${client.user.tag}`);
      startupLog(`Serving ${client.guilds.cache.size} guild(s)`);
      startupLog(`Loaded ${client.commands.size} commands`);

      if (client.config?.features?.music) {
        initRiffyAfterReady(client);
      }

      try {
        const result = await reconcileSpawnerTicketPermissions(client);
        startupLog(`Spawner ticket permissions: removed old Staff Team grants from ${result.updated} ticket(s), ${result.errors} error(s).`);
      } catch (error) {
        logger.warn('Could not reconcile spawner ticket permissions:', error);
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
