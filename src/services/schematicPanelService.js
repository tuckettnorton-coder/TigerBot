import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags } from 'discord.js';
import { withUpdatePostLock } from '../utils/updatePostLock.js';
import { logger } from '../utils/logger.js';

const BROWSE_ID = 'schematic_panel:browse';
const BOOST_BROWSE_ID = 'boost_schematic_browse';
const panelKey = (guildId, channelId) => 'guild:' + guildId + ':schematic-panel:' + channelId;

function panelPayload() {
  const embed = new EmbedBuilder()
    .setTitle('📁 Schematic Selection Menu')
    .setDescription('**Choose a category below to browse available schematics.**');

  const button = new ButtonBuilder()
    .setCustomId(BROWSE_ID)
    .setLabel('Browse Schematics')
    .setStyle(ButtonStyle.Primary);

  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(button)] };
}

function isOwnPanel(message, client, customId = BROWSE_ID) {
  return message.author?.id === client.user?.id &&
    message.components?.some(row => row.components?.some(component => component.customId === customId));
}

async function deletePanel(message, client) {
  if (!message || !isOwnPanel(message, client)) return;
  try {
    await message.delete();
  } catch (error) {
    if (Number(error.code) !== 10008) throw error;
  }
}

async function replacePanel(client, channel, previous) {
  const key = panelKey(channel.guild.id, channel.id);
  if (previous?.messageId) {
    let old;
    try {
      old = await channel.messages.fetch({ message: previous.messageId, force: true });
    } catch (error) {
      if (Number(error.code) !== 10008) throw error;
    }
    await deletePanel(old, client);
  }
  const sent = await channel.send(panelPayload());
  try {
    await client.db.set(key, { enabled: true, messageId: sent.id });
  } catch (error) {
    await sent.delete().catch(() => {});
    throw error;
  }
  return sent;
}

export async function postSchematicPanel(client, channel) {
  if (!client?.db) throw new Error('The database is unavailable.');
  return withUpdatePostLock(channel.id, async () => {
    const key = panelKey(channel.guild.id, channel.id);
    const previous = await client.db.get(key, null);
    // On manual posting, remove older regular panels in recent history, including
    // panels posted before sticky state was introduced. Never touch booster panels.
    const recent = await channel.messages.fetch({ limit: 100 });
    for (const message of recent.values()) {
      if (message.id !== previous?.messageId) await deletePanel(message, client);
    }
    return replacePanel(client, channel, previous);
  });
}

export async function refreshSchematicPanel(message, client) {
  // Ignore both schematic panel types to prevent two sticky panels from
  // triggering one another if they are configured in the same channel.
  if (!message.guild || !client.db || message.flags?.has(MessageFlags.Ephemeral) ||
      isOwnPanel(message, client) || isOwnPanel(message, client, BOOST_BROWSE_ID)) return;

  const key = panelKey(message.guild.id, message.channelId);
  const first = await client.db.get(key, null);
  if (!first?.enabled) return;

  return withUpdatePostLock(message.channelId, async () => {
    const previous = await client.db.get(key, null);
    if (!previous?.enabled) return;
    if (previous.messageId && BigInt(previous.messageId) >= BigInt(message.id)) return;

    // Only respond to public messages, not private browse/download replies.
    if (message.author?.bot || message.webhookId || message.interactionMetadata || message.interaction) {
      let publicMessage;
      try {
        publicMessage = await message.channel.messages.fetch({ message: message.id, force: true, cache: false });
      } catch (error) {
        if (Number(error.code) !== 10008) logger.warn('Could not verify public schematic sticky trigger:', error?.message || error);
        return;
      }
      if (!publicMessage || publicMessage.flags?.has(MessageFlags.Ephemeral)) return;
    }
    await replacePanel(client, message.channel, previous);
  });
}
