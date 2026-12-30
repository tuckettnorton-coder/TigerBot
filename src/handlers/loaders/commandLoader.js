import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { Collection } from 'discord.js';
import { logger } from '../../utils/logger.js';
import botConfig from '../../config/bot.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MAX_COMMANDS = 100;
const COMMAND_COUNT_WARN_THRESHOLD = 90;
const PRIORITY_COMMANDS = ['updatepanel', 'giveaway', 'auto-giveaway', 'schematic', 'render', 'server'];
const REMOVED_COMMAND_NAMES = new Set(['avatar', 'fight', 'search', 'weather', 'work', 'massban', 'masskick', 'todo']);

function getSubcommandInfo(commandData) {
    const subcommands = [];
    
    if (commandData.options) {
        for (const option of commandData.options) {
            if (option.type === 1) {
                subcommands.push(option.name);
            } else if (option.type === 2) {
                if (option.options) {
                    for (const subOption of option.options) {
                        if (subOption.type === 1) {
                            subcommands.push(`${option.name}/${subOption.name}`);
                        }
                    }
                }
            }
        }
    }
    
    return subcommands;
}

async function getAllFiles(directory, fileList = []) {
    const files = await fs.readdir(directory, { withFileTypes: true });
    
    for (const file of files) {
        const filePath = path.join(directory, file.name);
        
        if (file.isDirectory()) {
            if (file.name === 'modules') {
                continue;
            }
            await getAllFiles(filePath, fileList);
        } else if (file.name.endsWith('.js')) {
            fileList.push(filePath);
        }
    }
    
    return fileList;
}

export async function loadCommands(client) {
    client.commands = new Collection();
    const commandsPath = path.join(__dirname, '../../commands');
    const commandFiles = await getAllFiles(commandsPath);
    
    logger.info(`Found ${commandFiles.length} command files to load`);
    
    const uniqueCommandNames = new Set();

    // Schematic commands are a first-class tool and must always be loaded even if
    // command discovery changes or a deployment uses a stale command index.
    if (!uniqueCommandNames.has('schematic')) {
        try {
            const schematicModule = await import('../../commands/Tools/schematic.js');
            const schematicCommand = schematicModule.default || schematicModule;
            if (schematicCommand?.data?.name && schematicCommand?.execute) {
                schematicCommand.category = 'Tools';
                schematicCommand.filePath = path.join(commandsPath, 'Tools', 'schematic.js').replace(/\\\\/g, '/');
                uniqueCommandNames.add('schematic');
                client.commands.set('schematic', schematicCommand);
                logger.info('Loaded command: schematic (explicit tool registration)');
            }
        } catch (error) {
            logger.error('Error explicitly loading schematic command:', error);
        }
    }

    // Render must be loaded explicitly like /schematic so it is always present
    // in the command collection before slash-command registration.
    if (!uniqueCommandNames.has('render')) {
        try {
            const renderModule = await import('../../commands/Tools/render.js');
            const renderCommand = renderModule.default || renderModule;
            if (renderCommand?.data?.name && renderCommand?.execute) {
                renderCommand.category = 'Tools';
                renderCommand.filePath = path.join(commandsPath, 'Tools', 'render.js').replace(/\\\\/g, '/');
                uniqueCommandNames.add('render');
                client.commands.set('render', renderCommand);
                logger.info('Loaded command: render (explicit tool registration)');
            }
        } catch (error) {
            logger.error('Error explicitly loading render command:', error);
        }
    }
    
    for (const filePath of commandFiles) {
        try {
            // This file exports reusable editor helpers, not a slash command.
            // It remains importable by the spawner editor button handlers.
            if (path.basename(filePath) === 'spawnerEditor.js') {
                logger.debug('Skipping helper-only module in command loader: ' + filePath);
                continue;
            }

            const normalizedPath = filePath.replace(/\\/g, '/');
            const commandDir = path.dirname(filePath);
            const category = path.basename(commandDir);
            const commandModule = await import(`file://${filePath}`);
            const command = commandModule.default || commandModule;
            
            if (!command.data || !command.execute) {
                logger.warn(`Command at ${filePath} is missing required "data" or "execute" property.`);
                continue;
            }
            
            command.category = category;
            command.filePath = normalizedPath;
            const primaryCommandName = command.data.name;
            if (REMOVED_COMMAND_NAMES.has(primaryCommandName)) {
                logger.debug(`Skipping removed command /${primaryCommandName}`);
                continue;
            }
            
            if (!uniqueCommandNames.has(primaryCommandName)) {
                uniqueCommandNames.add(primaryCommandName);
                client.commands.set(primaryCommandName, command);
            }
            
            for (const extra of commandModule.globalCommands || []) {
                const name = extra.data.name;
                if (uniqueCommandNames.has(name) || REMOVED_COMMAND_NAMES.has(name)) continue;
                uniqueCommandNames.add(name);
                client.commands.set(name, { ...extra, category, global: true });
            }

            const subcommands = getSubcommandInfo(command.data.toJSON());
            logger.info(`Loaded command: ${primaryCommandName} from ${normalizedPath} (category: ${category})`);
            
            if (subcommands.length > 0) {
                logger.info(`  - Subcommands: ${subcommands.join(', ')}`);
            }
        } catch (error) {
            logger.error(`Error loading command from ${filePath}:`, error);
        }
    }
    
    const uniqueCommands = new Set();
    for (const [name, command] of client.commands.entries()) {
        if (command.data && command.data.name) uniqueCommands.add(command.data.name);
    }
    
    logger.info(`Loaded ${uniqueCommands.size} commands`);
    return client.commands;
}

function normalizeRequiredOptionOrder(options, commandName, context = commandName) {
    if (!Array.isArray(options)) return false;

    let changed = false;
    const required = options.filter(option => option.required === true);
    const optional = options.filter(option => option.required !== true);
    const sorted = [...required, ...optional];

    if (sorted.some((option, index) => option !== options[index])) {
        options.splice(0, options.length, ...sorted);
        changed = true;
        logger.warn(
            `Reordered required options before optional options for /${commandName} (${context}) to satisfy Discord command registration.`
        );
    }

    for (const option of options) {
        if (Array.isArray(option.options)) {
            const childChanged = normalizeRequiredOptionOrder(
                option.options,
                commandName,
                `${context} > ${option.name || 'options'}`
            );
            changed = changed || childChanged;
        }
    }

    return changed;
}

function collectCommandPayloads(client) {
    const commands = [];
    let totalSubcommands = 0;
    const registeredNames = new Set();

    for (const command of client.commands.values()) {
        if (!command.data || typeof command.data.toJSON !== 'function') {
            logger.warn(`Command missing data or toJSON method: ${command}`);
            continue;
        }

        const commandName = command.data.name;
        if (REMOVED_COMMAND_NAMES.has(commandName) || registeredNames.has(commandName)) continue;

        registeredNames.add(commandName);
        const commandJson = command.data.toJSON();
        // Discord rejects subcommand payloads that place optional options before
        // required ones. Normalize each option group before registering commands.
        normalizeRequiredOptionOrder(commandJson.options, commandName);
        commands.push(commandJson);
        totalSubcommands += getSubcommandInfo(commandJson).length;
    }

    return { commands, totalSubcommands };
}

function validateCommands(commands) {
    const validationErrors = [];

    for (const cmd of commands) {
        if (cmd.name && cmd.name.length > 32) validationErrors.push(`Command ${cmd.name} has name longer than 32 chars`);
        if (cmd.description && cmd.description.length > 110) validationErrors.push(`Command ${cmd.name} has description longer than 110 chars`);

        if (!cmd.options) continue;

        for (const option of cmd.options) {
            if (option.name && option.name.length > 32) validationErrors.push(`Command ${cmd.name} option ${option.name} has name longer than 32 chars`);
            if (option.description && option.description.length > 110) validationErrors.push(`Command ${cmd.name} option ${option.name} has description longer than 110 chars`);
            if (!option.options) continue;

            for (const subOption of option.options) {
                if (subOption.name && subOption.name.length > 32) validationErrors.push(`Command ${cmd.name} subcommand ${option.name} option ${subOption.name} has name longer than 32 chars`);
                if (subOption.description && subOption.description.length > 110) validationErrors.push(`Command ${cmd.name} subcommand ${option.name} option ${subOption.name} has name longer than 32 chars`);
            }
        }
    }

    if (validationErrors.length > 0) {
        logger.error('Command validation failed. Errors:');
        validationErrors.forEach(error => logger.error(`  - ${error}`));
        throw new Error(`Command validation failed with ${validationErrors.length} errors`);
    }
}

function reportCapacity(commands, scope) {
    const count = commands.filter(c => (c.type ?? 1) === 1).length;
    const status = `${scope} slash commands: ${count}/${MAX_COMMANDS}`;
    if (count > MAX_COMMANDS) logger.error(`${status}. Limit exceeded.`);
    else if (count >= COMMAND_COUNT_WARN_THRESHOLD) logger.warn(`${status}. ${MAX_COMMANDS - count} slots left.`);
    else logger.info(status);
}

function prepareCommandsForRegistration(commands) {
    const menus = commands.filter(c => (c.type ?? 1) !== 1);
    const slash = commands.filter(c => (c.type ?? 1) === 1);
    if (slash.length <= MAX_COMMANDS) return commands;

    const priority = slash.filter(command => PRIORITY_COMMANDS.includes(command.name));
    const regular = slash.filter(command => !PRIORITY_COMMANDS.includes(command.name));
    return [...priority, ...regular].slice(0, MAX_COMMANDS).concat(menus);
}

async function removeStaleRemovedCommands(client, clientId, guildId) {
    const existingCommands = await client.rest.get(
        `/applications/${clientId}/guilds/${guildId}/commands`
    );

    for (const command of existingCommands) {
        if (!REMOVED_COMMAND_NAMES.has(command.name)) continue;

        await client.rest.delete(
            `/applications/${clientId}/guilds/${guildId}/commands/${command.id}`
        );
        logger.info(`Removed stale slash command /${command.name} from guild ${guildId}`);
    }
}

async function registerGlobalCommands(client, clientId, commands, totalSubcommands) {
    if (!clientId) throw new Error('CLIENT_ID is required for slash command registration');
    if (!client.rest) throw new Error('Discord REST client is not available for slash command registration');

    logger.info(`Preparing ${commands.length} commands with ${totalSubcommands} subcommands`);
    validateCommands(commands);
    // Discord has independent guild and global quotas. Keep all original
    // guild commands and register the giveaway family once across servers.
    const globalNames = new Set(commands.filter(c => client.commands.get(c.name)?.global).map(c => c.name));
    const globalCommands = commands.filter(c => globalNames.has(c.name));
    const serverCommands = commands.filter(c => !globalNames.has(c.name));
    reportCapacity(globalCommands, 'Global');
    reportCapacity(serverCommands, 'Server');
    const commandsToRegister = prepareCommandsForRegistration(serverCommands);
    await client.rest.put(`/applications/${clientId}/commands`, { body: globalCommands });

    for (const guild of client.guilds.cache.values()) {
        try {
            await removeStaleRemovedCommands(client, clientId, guild.id);
            await client.rest.put(`/applications/${clientId}/guilds/${guild.id}/commands`, { body: commandsToRegister });

            const registeredGuildCommands = await client.rest.get(
                `/applications/${clientId}/guilds/${guild.id}/commands`
            );

            const registeredCommandNames = new Set(
                registeredGuildCommands.map(command => command.name)
            );

            const missingCommands = commandsToRegister
                .map(command => command.name)
                .filter(name => !registeredCommandNames.has(name));

            if (missingCommands.length > 0) {
                logger.error(
                    `Guild ${guild.id} is missing ${missingCommands.length} registered command(s): ${missingCommands.join(', ')}`
                );
            } else {
                logger.info(`Registered and verified ${commandsToRegister.length} commands immediately in guild ${guild.id}`);
            }
        } catch (error) {
            logger.warn(`Could not register guild commands in ${guild.id}: ${error.message}`);
        }
    }
}

export async function registerCommands(client, options = {}) {
    const { clientId = null } = options;

    try {
        const { commands, totalSubcommands } = collectCommandPayloads(client);
        await registerGlobalCommands(client, clientId, commands, totalSubcommands);
    } catch (error) {
        logger.error('Error registering commands:', error);
        throw error;
    }
}

export async function reloadCommand(client, commandName) {
    const command = client.commands.get(commandName);
    
    if (!command) return { success: false, message: `Command "${commandName}" not found` };
    
    try {
        const commandPath = path.resolve(command.filePath);
        const moduleUrl = pathToFileURL(commandPath);
        moduleUrl.searchParams.set('t', Date.now().toString());
        const newCommand = (await import(moduleUrl.href)).default;
        client.commands.set(commandName, newCommand);
        logger.info(`Reloaded command: ${commandName}`);
        return { success: true, message: `Successfully reloaded command "${commandName}"` };
    } catch (error) {
        logger.error(`Error reloading command "${commandName}":`, error);
        return { success: false, message: `Error reloading command: ${error.message}` };
    }
}
