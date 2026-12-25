import { hasGuildBypass, isGuildAdmin } from '../utils/guildAccess.js';
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, StringSelectMenuBuilder, PermissionFlagsBits, MessageFlags } from 'discord.js';
import { withUpdatePostLock } from '../utils/updatePostLock.js';
import { logger } from '../utils/logger.js';

export const BOOSTER_ROLE = '1531164375472144455';
export const BOOSTER_ONLY = '❌ Oops! This is for server boosters only.';
export const BROWSE_ID = 'boost_schematic_browse';
export const DOWNLOAD_ID = 'boost_schematic_download';
export const REMOVE_ID = 'boost_schematic_remove';
const libraryKey = guildId => 'guild:' + guildId + ':boost-schematic-library';
const panelKey = (guildId, channelId) => 'guild:' + guildId + ':boost-schematic-panel:' + channelId;
const folder = guildId => path.resolve('data', 'boost-schematics', guildId);
const libraryLock = guildId => 'boost-schematic-library:' + guildId;

export function isAdmin(interaction) {
  return hasGuildBypass(interaction) || Boolean(interaction.guildId && interaction.memberPermissions?.has(PermissionFlagsBits.Administrator));
}

export async function hasBoosterRole(interaction) {
  if (!interaction.guild || !interaction.user) return false;
  // Fetch the current member rather than trusting an old dropdown or stale cache.
  const member = await interaction.guild.members.fetch({ user: interaction.user.id, force: true });
  return isGuildAdmin(interaction.guild, interaction.user.id, member) || member.roles.cache.has(BOOSTER_ROLE);
}

export async function listBoostSchematics(client, guildId) {
  if (!client.db) throw new Error('The database is unavailable.');
  const value = await client.db.get(libraryKey(guildId), []);
  return Array.isArray(value) ? value : [];
}

export async function addBoostSchematic(client, guildId, { title, filename, buffer, uploadedBy }) {
  return withUpdatePostLock(libraryLock(guildId), async () => {
    const entries = await listBoostSchematics(client, guildId);
    const id = randomUUID();
    const entry = { id, title, filename, uploadedBy, uploadedAt: new Date().toISOString() };
    await mkdir(folder(guildId), { recursive: true });
    const filePath = path.join(folder(guildId), id);
    await writeFile(filePath, buffer, { flag: 'wx' });
    try {
      await client.db.set(libraryKey(guildId), [...entries, entry]);
    } catch (error) {
      await unlink(filePath).catch(() => {});
      throw error;
    }
    return entry;
  });
}

export async function readBoostSchematic(client, guildId, id) {
  return withUpdatePostLock(libraryLock(guildId), async () => {
    const entry = (await listBoostSchematics(client, guildId)).find(item => item.id === id);
    if (!entry) return null;
    return { ...entry, buffer: await readFile(path.join(folder(guildId), entry.id)) };
  });
}

export async function removeBoostSchematic(client, guildId, id) {
  return withUpdatePostLock(libraryLock(guildId), async () => {
    const entries = await listBoostSchematics(client, guildId);
    const entry = entries.find(item => item.id === id);
    if (!entry) return null;
    await client.db.set(libraryKey(guildId), entries.filter(item => item.id !== id));
    try {
      await unlink(path.join(folder(guildId), entry.id));
    } catch (error) {
      if (error.code !== 'ENOENT') logger.warn('Could not delete removed booster schematic file:', error);
    }
    return entry;
  });
}

export function boostPanelPayload() {
  const embed = new EmbedBuilder()
    .setTitle('💎 Booster Schematic Selection Menu')
    .setDescription('**Browse exclusive schematics for server boosters.**')
    .setColor(0xF47FFF);
  const button = new ButtonBuilder().setCustomId(BROWSE_ID)
    .setLabel('Browse Schematics').setStyle(ButtonStyle.Primary);
  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(button)], allowedMentions: { parse: [] } };
}

export function boostMenu(entries, customId, page = 0) {
  const sorted = [...entries].reverse();
  const pageCount = Math.max(1, Math.ceil(sorted.length / 23));
  const current = Math.max(0, Math.min(pageCount - 1, page));
  const options = sorted.slice(current * 23, current * 23 + 23).map(entry => ({
    label: String(entry.title || entry.filename || 'Untitled').slice(0, 100),
    description: String(entry.filename || 'Schematic file').slice(0, 100),
    value: entry.id,
  }));
  if (current > 0) options.push({ label: '← Previous page', value: 'page:' + (current - 1) });
  if (current < pageCount - 1) options.push({ label: 'Next page →', value: 'page:' + (current + 1) });
  const menu = new StringSelectMenuBuilder().setCustomId(customId)
    .setPlaceholder('Choose a schematic (' + (current + 1) + '/' + pageCount + ')')
    .addOptions(options);
  return new ActionRowBuilder().addComponents(menu);
}

export async function getBoostPanel(client, guildId, channelId) {
  return client.db.get(panelKey(guildId, channelId), null);
}

function isOwnPanel(message, client) {
  return message.author?.id === client.user?.id &&
    message.components?.some(row => row.components?.some(component => component.customId === BROWSE_ID));
}

async function deleteOldPanel(channel, client, id) {
  if (!id) return;
  let old;
  try {
    old = await channel.messages.fetch({ message: id, force: true });
  } catch (error) {
    if (Number(error.code) === 10008) return; // Unknown Message: already deleted.
    throw error;
  }
  if (isOwnPanel(old, client)) {
    try { await old.delete(); }
    catch (error) { if (Number(error.code) !== 10008) throw error; }
  }
}

async function replacePanel(client, channel, previous) {
  const key = panelKey(channel.guild.id, channel.id);
  await deleteOldPanel(channel, client, previous?.messageId);
  const sent = await channel.send(boostPanelPayload());
  try {
    await client.db.set(key, { enabled: true, messageId: sent.id });
  } catch (error) {
    await sent.delete().catch(() => {});
    throw error;
  }
  return sent;
}

export async function postBoostPanel(client, channel) {
  return withUpdatePostLock(channel.id, async () => {
    const previous = await getBoostPanel(client, channel.guild.id, channel.id);
    return replacePanel(client, channel, previous);
  });
}

export async function removeBoostPanel(client, channel) {
  return withUpdatePostLock(channel.id, async () => {
    const previous = await getBoostPanel(client, channel.guild.id, channel.id);
    if (!previous?.enabled) return false;
    await deleteOldPanel(channel, client, previous.messageId);
    await client.db.set(panelKey(channel.guild.id, channel.id), { enabled: false, messageId: null });
    return true;
  });
}

export async function refreshBoostPanel(message, client) {
  // Ephemeral interaction replies are not public channel messages. Never move
  // the panel for a private dropdown, download, or command response.
  if (!message.guild || !client.db || message.flags?.has(MessageFlags.Ephemeral) || isOwnPanel(message, client)) return;
  // Check before locking to avoid adding a lock for channels without a panel.
  const first = await getBoostPanel(client, message.guild.id, message.channelId);
  if (!first?.enabled) return;
  return withUpdatePostLock(message.channelId, async () => {
    const previous = await getBoostPanel(client, message.guild.id, message.channelId);
    if (!previous?.enabled) return;
    if (previous.messageId && BigInt(previous.messageId) >= BigInt(message.id)) return;
    // Verify bot/webhook/interaction replies are actually visible in channel
    // history, even if their gateway message object did not include the flag.
    if (message.author?.bot || message.webhookId || message.interactionMetadata || message.interaction) {
      let publicMessage;
      try {
        publicMessage = await message.channel.messages.fetch({ message: message.id, force: true, cache: false });
      } catch (error) {
        if (Number(error.code) !== 10008) logger.warn('Could not verify public booster sticky trigger:', error?.message || error);
        return;
      }
      if (!publicMessage || publicMessage.flags?.has(MessageFlags.Ephemeral)) return;
    }
    await replacePanel(client, message.channel, previous);
  });
}
