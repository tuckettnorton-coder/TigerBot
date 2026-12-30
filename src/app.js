import 'dotenv/config';
import { TigerLevels } from './services/tigerLevels.js';
import { TeamStats } from './services/teamStats.js';
import { updateRosters } from './services/teamStatsPanel.js';
import { Client, Collection, GatewayIntentBits } from 'discord.js';
import { REST } from '@discordjs/rest';
import express from 'express';
import cron from 'node-cron';

import config from './config/application.js';
import { initializeDatabase } from './utils/database.js';
import { getGuildConfig } from './services/config/guildConfig.js';
import { getServerCounters, saveServerCounters, updateCounter } from './services/serverstatsService.js';
import { logger, startupLog, shutdownLog } from './utils/logger.js';
import { checkBirthdays } from './services/birthdayService.js';
import { processGiveawaySchedules } from './services/giveawayScheduler.js';
import { cleanupTranscripts } from './services/transcriptStore.js';
import { processCloseRequestTimers } from './services/ticketService.js';
import { processServerBackups } from './services/serverBackupService.js';
import { processAutoMessages } from './services/autoMessageScheduler.js';
import { restoreCountdowns } from './handlers/countdownButtons.js';
import { loadCommands, registerCommands as registerSlashCommands } from './handlers/loaders/commandLoader.js';
import { runSafeTask, handleTaskError, ErrorCodes } from './utils/errorHandler.js';
import { initializeMusic } from './services/music/riffySetup.js';
import { shutdownMusic } from './services/music/playerHandler.js';
import pkg from '../package.json' with { type: 'json' };
import { EXPECTED_SCHEMA_VERSION, EXPECTED_SCHEMA_LABEL } from './config/database/schemaVersion.js';
import { acquireBotInstanceLock, releaseBotInstanceLock } from './utils/instanceLock.js';

class TitanBot extends Client {
  constructor() {
    super({
      intents: [
        
        GatewayIntentBits.Guilds,                        
        GatewayIntentBits.GuildMembers,                 

        GatewayIntentBits.GuildMessages,                
        GatewayIntentBits.GuildMessageReactions,        
        GatewayIntentBits.MessageContent,               
        GatewayIntentBits.DirectMessages,

        GatewayIntentBits.GuildVoiceStates,             

        GatewayIntentBits.GuildModeration, // Bans and guild audit-log entry events                    
      ],
    });

    this.config = config;
    this.commands = new Collection();
    this.events = new Collection();
    this.buttons = new Collection();
    this.selectMenus = new Collection();
    this.modals = new Collection();
    this.cooldowns = new Collection();
    this.cronJobsStarted = false;
    this.db = null;
    this.rest = new REST({ version: '10' }).setToken(config.bot.token);
  }

  async start() {
    try {
      startupLog('Starting TitanBot...');
      await new Promise(resolve => setTimeout(resolve, 1000));
      
      startupLog('Initializing database...');
      const dbInstance = await initializeDatabase();
      this.db = dbInstance.db;

      // Check database status and report
      const dbStatus = this.db.getStatus();

      // PostgreSQL gets a cross-process advisory lock. When using the
      // current local-file fallback, use a heartbeat lock file instead so two
      // processes on the same host cannot each run an independent scheduler.
      const acquired = await acquireBotInstanceLock();
      if (!acquired) {
        throw new Error(
          'Another TigerBot instance already holds the single-instance lock. Stop the other process before starting this one; two copies can duplicate giveaway posts.'
        );
      }
      startupLog(dbStatus.isDegraded
        ? '✅ Local single-instance lock acquired (file-backed storage)'
        : '✅ Single-instance PostgreSQL lock acquired');

      if (dbStatus.isDegraded) {
        const intentionallyInMemory = dbStatus.degradedReason === 'IN_MEMORY_MODE_ENABLED';
        logger.warn('');
        logger.warn('╔══════════════════════════════════════════════════════════════╗');
        logger.warn('║ ⚠️  POSTGRESQL UNAVAILABLE — USING LOCAL FILE STORAGE        ║');
        logger.warn('║ Giveaway schedules and entries can work without PostgreSQL. ║');
        logger.warn('║ Local data survives process restarts while this file remains.║');
        logger.warn('║ It is NOT shared between separate hosts/containers.           ║');
        logger.warn(intentionallyInMemory
          ? '║ PostgreSQL was intentionally skipped by environment setting. ║'
          : '║ Check PostgreSQL later if you want shared cross-host storage. ║');
        logger.warn('╚══════════════════════════════════════════════════════════════╝');
        logger.warn('');
      } else {
        startupLog(`✅ Database Status: ${dbStatus.connectionType} (fully operational)`);
      }
      
      startupLog('Starting web server...');
      this.startWebServer();
      
      startupLog('Loading commands...');
      await loadCommands(this);
      startupLog(`Commands loaded: ${this.commands.size}`);
      
      startupLog('Loading handlers...');
      await this.loadHandlers();
      startupLog('Handlers loaded');

      this.tigerLevels = new TigerLevels(this.db);
      this.tigerLevels.install(this);
      this.teamStats = new TeamStats();
      this.teamStats.install(this, updateRosters);
      initializeMusic(this);
      
      startupLog('Logging into Discord...');
      await this.login(this.config.bot.token);
      startupLog('Discord login successful');
      
      startupLog('Registering slash commands globally...');
      await this.registerCommands();
      startupLog('Slash commands registration complete');
      
      const databaseMode = dbStatus.isDegraded
        ? 'Local file-backed fallback (host filesystem)'
        : 'Connected (persistent database)';
      const handlerSummary = `${this.buttons.size} buttons, ${this.selectMenus.size} menus, ${this.modals.size} modals`;
      startupLog(
        `ONLINE ✅ | ${this.commands.size} commands loaded | ${handlerSummary} | Database: ${databaseMode}`
      );
      
      this.setupCronJobs();
    } catch (error) {
      logger.error('Failed to start bot:', error);
      process.exit(1);
    }
  }

  startWebServer() {
    const app = express();
    const configuredPort = Number(this.config.api?.port || process.env.PORT || 3000);
    const maxPortRetryAttempts = Number(process.env.PORT_RETRY_ATTEMPTS || 5);
    const host = process.env.WEB_HOST || '0.0.0.0';
    const corsOrigin = this.config.api?.cors?.origin || '*';
    
    app.use((req, res, next) => {
      const allowedOrigins = Array.isArray(corsOrigin) ? corsOrigin : [corsOrigin];
      const origin = req.headers.origin;
      
      if (allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
        res.header('Access-Control-Allow-Origin', origin || '*');
      }
      res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      
      if (req.method === 'OPTIONS') {
        return res.sendStatus(200);
      }
      next();
    });

    const requestCounts = new Map();
    const windowMs = this.config.api?.rateLimit?.windowMs || 60000;
    const maxRequests = this.config.api?.rateLimit?.max || 100;
    
    app.use((req, res, next) => {
      const ip = req.ip;
      const now = Date.now();
      const windowStart = now - windowMs;
      
      if (!requestCounts.has(ip)) {
        requestCounts.set(ip, []);
      }
      
      const times = requestCounts.get(ip).filter(t => t > windowStart);
      
      if (times.length >= maxRequests) {
        return res.status(429).json({ error: 'Too many requests' });
      }
      
      times.push(now);
      requestCounts.set(ip, times);
      next();
    });

    app.get('/health', (req, res) => {
      const dbStatus = this.db?.getStatus?.() || { isDegraded: 'unknown' };
      const status = {
        status: 'healthy',
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        database: {
          connected: dbStatus.connectionType !== 'none',
          degraded: dbStatus.isDegraded,
          type: dbStatus.connectionType
        }
      };
      res.status(200).json(status);
    });

    app.get('/ready', (req, res) => {
      const dbStatus = this.db?.getStatus?.() || { isDegraded: true, connectionType: 'none' };
      const storageReady = !dbStatus.isDegraded || dbStatus.isPersistent === true;
      const isReady = this.isReady() && storageReady;

      const metrics = {
        guildCount: this.guilds?.cache?.size ?? 0,
        commandCount: this.commands?.size ?? 0,
        database: {
          mode: dbStatus.connectionType,
          degraded: dbStatus.isDegraded,
          persistent: dbStatus.isPersistent ?? false,
          localFileBacked: dbStatus.localFileBacked ?? false,
          degradedReason: dbStatus.degradedReason ?? null,
        },
        schemaVersion: EXPECTED_SCHEMA_VERSION,
        schemaLabel: EXPECTED_SCHEMA_LABEL,
      };

      if (isReady) {
        return res.status(200).json({
          ready: true,
          message: 'Bot is ready',
          metrics,
        });
      }

      res.status(503).json({
        ready: false,
        reason: !this.isReady() ? 'Bot not Ready' : 'Storage unavailable',
        metrics,
      });
    });

    app.get('/', (req, res) => {
      res.status(200).json({ 
        message: 'TitanBot System Online',
        version: pkg.version,
        timestamp: new Date().toISOString()
      });
    });

    const startServer = (port, attempt = 0) => {
      let hasStartedListening = false;
      const server = app.listen(port, host, () => {
        hasStartedListening = true;
        this.webServer = server;
        startupLog(`✅ Web Server running on ${host}:${port}`);
        startupLog(`Health endpoint: http://${host}:${port}/health`);
        startupLog(`Ready endpoint: http://${host}:${port}/ready`);
      });

      server.on('error', (error) => {
        const errorCode = error?.code || 'UNKNOWN_ERROR';
        const errorMessage = error?.message || 'Unknown server error';

        if (!hasStartedListening && errorCode === 'EADDRINUSE' && attempt < maxPortRetryAttempts) {
          const nextPort = port + 1;
          startupLog(`Port ${port} is already in use. Trying port ${nextPort}...`);
          setTimeout(() => startServer(nextPort, attempt + 1), 250);
          return;
        }

        if (hasStartedListening && errorCode === 'EADDRINUSE') {
          logger.warn(`Web server reported a duplicate bind warning on ${host}:${port}, but the bot remains online.`);
          return;
        }

        logger.error(`❌ Web server error on port ${port} (${errorCode}): ${errorMessage}`);

        if (!hasStartedListening) {
          process.exit(1);
        }
      });
    };

    startServer(configuredPort, 0);
  }

  setupCronJobs() {
    if (this.cronJobsStarted) {
      logger.warn('Cron jobs were already registered for this process; skipping duplicate setup.');
      return;
    }
    this.cronJobsStarted = true;
    const cleanTranscripts = runSafeTask('transcript_cleanup', async () => {
      const result = await cleanupTranscripts();
      if (result.archivesAndMirrors || result.databaseKeys) logger.info('Expired transcript cleanup', result);
    });
    cron.schedule('0 * * * *', cleanTranscripts);
    void cleanTranscripts();
    cron.schedule('* * * * *', runSafeTask('server_backup_scheduler', () => processServerBackups(this)));
    void processServerBackups(this).catch(error => logger.warn('Initial server backup failed:', error.message));

    cron.schedule('0 6 * * *', runSafeTask('birthday_check', () => checkBirthdays(this)));
    cron.schedule('*/15 * * * *', runSafeTask('counter_update', () => this.updateAllCounters()));
    cron.schedule('* * * * * *', runSafeTask('giveaway_scheduler', () => processGiveawaySchedules(this)));
    cron.schedule('* * * * * *', runSafeTask('close_request_timer', () => processCloseRequestTimers(this)));
    cron.schedule('*/10 * * * * *', runSafeTask('auto_message_scheduler', () => processAutoMessages(this)));
  }

  async updateAllCounters() {
    if (!this.db) {
      logger.warn('Database not available for counter updates');
      return;
    }
    
    for (const [guildId, guild] of this.guilds.cache) {
      try {
        const counters = await getServerCounters(this, guildId);
        const validCounters = [];
        const orphanedCounters = [];
        
        for (const counter of counters) {
          if (counter && counter.type && counter.channelId && counter.enabled !== false) {
            const channel = guild.channels.cache.get(counter.channelId);
            if (channel) {
              validCounters.push(counter);
              await updateCounter(this, guild, counter);
            } else {
              orphanedCounters.push(counter);
              logger.info(`Removing orphaned counter ${counter.id} (type: ${counter.type}, deleted channel: ${counter.channelId}) from guild ${guildId}`);
            }
          }
        }
        
        // Save cleaned counters if any were orphaned
        // Save cleaned counters if any were orphaned
        if (orphanedCounters.length > 0) {
          await saveServerCounters(this, guildId, validCounters);
          logger.info(`Cleaned up ${orphanedCounters.length} orphaned counter(s) from guild ${guildId} during scheduled update`);
        }
      } catch (error) {
        logger.error(`Error updating counters for guild ${guildId}:`, error);
      }
    }
  }

  async loadHandlers() {
    startupLog('Loading handlers...');
    const handlers = [
      { path: 'events', type: 'default', required: true },
      { path: 'interactions', type: 'default', required: true }
    ];

    for (const handler of handlers) {
      try {
        startupLog(`Loading handler: ${handler.path}`);
        const module = await import(`./handlers/loaders/${handler.path}.js`);
        const loaderFn = handler.type.startsWith('named:')
          ? module[handler.type.split(':')[1]]
          : module.default;

        if (typeof loaderFn === 'function') {
          await loaderFn(this);
          startupLog(`✅ Loaded ${handler.path}`);
        } else {
          throw new Error(`Invalid loader export from ${handler.path}`);
        }
      } catch (error) {
        if (handler.required) {
          logger.error(`❌ Failed to load required handler ${handler.path}:`, error.message);
          throw error;
        } else if (error.code !== 'MODULE_NOT_FOUND') {
          logger.warn(`⚠️  Failed to load optional handler ${handler.path}:`, error.message);
        }
      }
    }
  }

  async registerCommands() {
    try {
      await registerSlashCommands(this, { clientId: this.config.bot.clientId });

      // Register /schematic directly as a final safeguard. This mirrors the same
      // guild registration endpoint used by the normal command loader and makes
      // sure the schematic command is visible even if command discovery changes.
      const schematicCommand = this.commands.get('schematic');
      if (schematicCommand?.data?.toJSON) {
        const schematicPayload = schematicCommand.data.toJSON();
        for (const guild of this.guilds.cache.values()) {
          try {
            const existing = await this.rest.get(
              `/applications/${this.config.bot.clientId}/guilds/${guild.id}/commands`
            );
            const existingSchematic = existing.find(command => command.name === 'schematic');

            if (existingSchematic) {
              await this.rest.patch(
                `/applications/${this.config.bot.clientId}/guilds/${guild.id}/commands/${existingSchematic.id}`,
                { body: schematicPayload }
              );
            } else {
              await this.rest.post(
                `/applications/${this.config.bot.clientId}/guilds/${guild.id}/commands`,
                { body: schematicPayload }
              );
            }

            logger.info(`Verified /schematic registration in guild ${guild.id}`);
          } catch (error) {
            logger.error(`Failed to register /schematic in guild ${guild.id}:`, error);
          }
        }
      } else {
        logger.error('The /schematic command was not loaded and could not be registered.');
      }

      // Register /render directly as a final safeguard, matching /schematic.
      const renderCommand = this.commands.get('render');
      if (renderCommand?.data?.toJSON) {
        const renderPayload = renderCommand.data.toJSON();
        for (const guild of this.guilds.cache.values()) {
          try {
            const existing = await this.rest.get(
              `/applications/${this.config.bot.clientId}/guilds/${guild.id}/commands`
            );
            const existingRender = existing.find(command => command.name === 'render');

            if (existingRender) {
              await this.rest.patch(
                `/applications/${this.config.bot.clientId}/guilds/${guild.id}/commands/${existingRender.id}`,
                { body: renderPayload }
              );
            } else {
              await this.rest.post(
                `/applications/${this.config.bot.clientId}/guilds/${guild.id}/commands`,
                { body: renderPayload }
              );
            }

            logger.info(`Verified /render registration in guild ${guild.id}`);
          } catch (error) {
            logger.error(`Failed to register /render in guild ${guild.id}:`, error);
          }
        }
      } else {
        logger.error('The /render command was not loaded and could not be registered.');
      }
    } catch (error) {
      logger.error('Error registering commands:', error);
    }
  }

  async shutdown(reason = 'UNKNOWN') {
    shutdownLog(`Bot is shutting down (${reason})...`);
    logger.info(`\n${'='.repeat(60)}`);
    logger.info(`🛑 Graceful Shutdown Initiated (${reason})`);
    logger.info(`${'='.repeat(60)}`);

    try {
      
      logger.info('Stopping cron jobs...');
      cron.getTasks().forEach(task => task.stop());
      logger.info('✅ Cron jobs stopped');

      logger.info('Stopping music players...');
      await shutdownMusic(this);
      logger.info('✅ Music players stopped');

      if (this.webServer) {
        logger.info('Closing web server...');
        await new Promise((resolve) => this.webServer.close(resolve));
        logger.info('✅ Web server closed');
      }

      // Stop receiving Gateway events before releasing the shared instance lock.
      logger.info('Destroying Discord client...');
      if (this.isReady()) {
        try {
          this.destroy();
          logger.info('✅ Discord client destroyed');
        } catch (error) {
          logger.warn('Discord client destroy warning (non-critical):', error.message);
        }
      }

      // Release the lock before closing the pool; the lock holds one checked-out connection.
      logger.info('Releasing single-instance PostgreSQL lock...');
      await this.teamStats?.stop().catch(error => logger.error('Stats shutdown failed', error));
      await releaseBotInstanceLock();

      // Close database connection
      // Close database connection
      if (this.db && this.db.db) {
        logger.info('Closing database connection...');
        try {
          if (this.db.db.pool) {
            await this.db.db.pool.end();
            logger.info('✅ Database connection closed');
          }
        } catch (error) {
          logger.warn('Error closing database pool:', error.message);
        }
      }

      logger.info('✅ Graceful shutdown complete');
  shutdownLog('Bot stopped successfully.');
      process.exit(0);
    } catch (error) {
      logger.error('Error during graceful shutdown:', error);
      process.exit(1);
    }
  }
}

try {
  const bot = new TitanBot();
  
  const setupShutdown = () => {
    process.on('SIGTERM', () => bot.shutdown('SIGTERM'));
    process.on('SIGINT', () => bot.shutdown('SIGINT'));
    
    process.on('uncaughtException', (error) => {
      // Process state may be corrupt after an uncaught throw; log and shut down cleanly.
      handleTaskError('uncaught_exception', error, { fatal: true });
      bot.shutdown('UNCAUGHT_EXCEPTION');
    });

    process.on('unhandledRejection', (reason) => {
      const code = reason?.code;
      if (code === 10062 || code === 40060 || code === 50027) {
        logger.warn('Recoverable Discord interaction rejection:', reason?.message || reason);
        return;
      }
      if (reason?.message?.includes('Queue is empty')) {
        return;
      }

      // A stray rejection is a bug to fix, not a reason to take the bot down.
      // Log loudly with full context; the central task handler categorizes it.
      handleTaskError('unhandled_rejection', reason instanceof Error ? reason : new Error(String(reason)), {
        errorCode: ErrorCodes.UNHANDLED_REJECTION,
      });
    });
  };
  
  setupShutdown();
  bot.start().catch((error) => {
    logger.error('Fatal error during bot startup:', error);
    bot.shutdown('STARTUP_ERROR');
  });
} catch (error) {
  logger.error('Fatal error during bot startup:', error);
  process.exit(1);
}

export default TitanBot;