import { logger } from '../logger.js';
import { GUILD_CONFIG_DEFAULTS } from '../../config/guild/guildConfigDefaults.js';
import { normalizeGuildConfig, validateGuildConfigOrThrow } from '../schemas.js';
import { createError, ErrorTypes } from '../errorHandler.js';
import { getGuildConfigKey } from './keys.js';

export function unwrapReplitData(data) {
    if (
        typeof data === 'object' &&
        data !== null &&
        data.ok !== undefined &&
        data.value !== undefined
    ) {
        return unwrapReplitData(data.value);
    }
    return data;
}

/**
 * Read the saved configuration on either supported persistent backend.
 * Defaults are only valid when there is genuinely no record. Never turn
 * failed reads into empty/default settings that a later update can overwrite.
 */
export async function readGuildConfig(client, guildId, context = {}) {
    try {
        if (!client?.db || typeof client.db.get !== 'function') {
            throw new Error('Database unavailable for guild configuration read');
        }

        const key = getGuildConfigKey(guildId);
        // isAvailable() only describes PostgreSQL; local file-backed storage
        // is also persistent and must be read normally.
        const rawConfig = typeof client.db.getDurable === 'function'
            ? await client.db.getDurable(key, null)
            : await client.db.get(key, null);

        if (rawConfig === null) {
            return normalizeGuildConfig({}, GUILD_CONFIG_DEFAULTS);
        }

        const cleanedConfig = unwrapReplitData(rawConfig);
        if (!cleanedConfig || typeof cleanedConfig !== 'object' || Array.isArray(cleanedConfig)) {
            throw new Error('Saved guild configuration is not a valid object');
        }
        return normalizeGuildConfig(cleanedConfig, GUILD_CONFIG_DEFAULTS);
    } catch (error) {
        logger.error(`Error fetching config for guild ${guildId}`, {
            error,
            traceId: context.traceId,
            guildId,
            userId: context.userId,
            command: context.command,
        });
        throw createError(
            'Failed to read saved server configuration',
            ErrorTypes.DATABASE,
            'Server settings could not be loaded. No configuration changes were made. Please try again when storage is available.',
            { guildId, ...context },
        );
    }
}

/**
 * Low-level guild config write. Validates payload and throws on failure.
 */
export async function writeGuildConfig(client, guildId, config, context = {}) {
    if (!client?.db || typeof client.db.set !== 'function') {
        throw createError(
            'Database client unavailable for guild config write',
            ErrorTypes.DATABASE,
            'Failed to save server configuration. The database is unavailable.',
            { guildId, ...context },
        );
    }

    const validated = validateGuildConfigOrThrow(config, { guildId, ...context });
    const saved = await client.db.set(getGuildConfigKey(guildId), validated);

    if (!saved) {
        throw createError(
            'Guild config write rejected by database layer',
            ErrorTypes.DATABASE,
            'Failed to save server configuration. Please try again.',
            { guildId, ...context },
        );
    }

    return validated;
}
