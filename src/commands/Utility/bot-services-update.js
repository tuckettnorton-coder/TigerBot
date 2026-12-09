import {
  ActionRowBuilder, ChannelType, ModalBuilder, PermissionFlagsBits,
  SlashCommandBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { TICKET_TYPES } from '../../config/ticketTypes.js';
import { getLatestUpdateDataFast, getUpdateState, setUpdateState } from '../../utils/updateState.js';
import { upsertUpdateMessage } from '../../utils/updateMessage.js';

export const BOT_SERVICES_CHANNEL_ID = '1579924328554823790';
const BOT_SERVICES_PING_ROLE_ID = '1528495941328441456';
export const BOT_SERVICE_TYPES = ['bot_support', 'custom_bot'];
export const DEFAULT_BOT_SERVICE_PRICING = [
  '# 🤖 Custom Discord Bot Price',
  '',
  '💠 **Base bot — €30-$32.58**',
  'Includes up to **10 features.**',
  '',
  '➕ **Each extra feature — €3-$3.26**',
  'For every feature more than 10.',
  '',
  '🖥️ **Hosting — from €2.73-$2.97/month**',
  'We host and keep your bot online. If you want to host it your self is **free** we will just send you the files and we will help you if you need help to host your bot',
  '',
  '🎨 **Custom branding — FREE**',
  'Your own bot name, avatar and colors are **free.**',
  '',
  '💨 **Express delivery:** We discuss it at ticket',
].join('\n');

export function buildBotServicesMenu() {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('bot_ticket_select')
      .setPlaceholder('Choose a bot service...')
      .addOptions(BOT_SERVICE_TYPES.map((id) => ({
        value: id,
        label: TICKET_TYPES[id].label,
        description: TICKET_TYPES[id].description,
        emoji: TICKET_TYPES[id].emoji,
      }))),
  );
}

export async function postBotServicesPanel(client, guildId, content = null) {
  const channel = await client.channels.fetch(BOT_SERVICES_CHANNEL_ID).catch(() => null);
  if (!channel || channel.type !== ChannelType.GuildText || channel.guildId !== guildId) {
    throw new Error('Bot services channel ' + BOT_SERVICES_CHANNEL_ID + ' was not found as a text channel in this server.');
  }
  for (const id of BOT_SERVICE_TYPES) {
    const definition = TICKET_TYPES[id];
    const category = await channel.guild.channels.fetch(definition.categoryId).catch(() => null);
    if (!category || category.type !== ChannelType.GuildCategory) {
      throw new Error('Missing Discord category for ' + definition.label + ': ' + definition.categoryId);
    }
  }
  const state = await getUpdateState(client, guildId);
  const messageContent = content == null ? (state.botServicesPricing || DEFAULT_BOT_SERVICE_PRICING) : String(content);
  if (!messageContent.trim() || messageContent.length > 1900) {
    throw new Error('Pricing message must contain 1–1900 characters.');
  }
  const message = await upsertUpdateMessage({
    client,
    channel,
    content: `<@&${BOT_SERVICES_PING_ROLE_ID}>\n\n${messageContent}`,
    allowedMentions: { parse: [], roles: [BOT_SERVICES_PING_ROLE_ID] },
    components: [buildBotServicesMenu()],
    matches: (item) => item.components?.some((row) => row.components?.some((component) => component.customId === 'bot_ticket_select')),
    previousMessageIds: state.botServicesPanelChannelId === channel.id ? [state.botServicesPanelMessageId] : [],
    label: 'bot services pricing and ticket panel',
    onSaved: async (savedMessage) => {
      const saved = await setUpdateState(client, guildId, {
        botServicesPricing: messageContent,
        botServicesPanelChannelId: channel.id,
        botServicesPanelMessageId: savedMessage.id,
      });
      if (!saved) throw new Error('Bot services panel posted, but its persistent state could not be saved.');
    },
  });
  return { channel, message };
}

export const data = new SlashCommandBuilder()
  .setName('bot-services-update')
  .setDescription('Edit and repost the bot services pricing and ticket panel')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);

export async function execute(interaction, unusedConfig, client) {
  if (!interaction.guildId || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    return interaction.reply({ content: '❌ Manage Server permission is required.', ephemeral: true });
  }
  const current = await getLatestUpdateDataFast(client || interaction.client, interaction.guildId, 'botServicesPricing', DEFAULT_BOT_SERVICE_PRICING);
  const modal = new ModalBuilder()
    .setCustomId('bot_services_update_modal')
    .setTitle('Update Bot Services')
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('pricing')
        .setLabel('Pricing message (plain Discord message)')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMinLength(1)
        .setMaxLength(1900)
        .setValue(String(current || DEFAULT_BOT_SERVICE_PRICING).slice(0, 1900)),
    ));
  return interaction.showModal(modal);
}
export default { data, execute };
