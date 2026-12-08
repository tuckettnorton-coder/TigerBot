import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { getLatestUpdateDataFast, getUpdateState, setUpdateState } from '../../utils/updateState.js';
import { upsertUpdateMessage } from '../../utils/updateMessage.js';

export const SHULKER_UPDATE_CHANNEL_ID = '1566189428131631266';
export const DEFAULT_SHULKER_FEES = Object.freeze({ smallOrderPriceM: 6, largeOrderPriceM: 3, refundFeePercent: 10 });

export function normalizeShulkerFees(fees = {}) {
  const source = fees && typeof fees === 'object' ? fees : {};
  return {
    smallOrderPriceM: source.smallOrderPriceM != null && Number.isFinite(Number(source.smallOrderPriceM)) && Number(source.smallOrderPriceM) >= 0 ? Number(source.smallOrderPriceM) : 6,
    largeOrderPriceM: source.largeOrderPriceM != null && Number.isFinite(Number(source.largeOrderPriceM)) && Number(source.largeOrderPriceM) >= 0 ? Number(source.largeOrderPriceM) : 3,
    refundFeePercent: Number.isFinite(Number(source.refundFeePercent)) ? Number(source.refundFeePercent) : 10,
  };
}

export function formatShulkerServiceMessage(rawFees = DEFAULT_SHULKER_FEES) {
  const fees = normalizeShulkerFees(rawFees);
  return [
    '# Inv/Hotbar Regear Service',
    '',
    '- Pricing is based on the cost of your inventory or hotbar materials.',
    '- Minimum order: **27 regear boxes**.',
    '- Orders must be in multiples of 27 (27, 54, 81, 108, etc.).',
    '',
    '## 💰 Pricing',
    `- **27–54 Regear Boxes:** ${fees.smallOrderPriceM}M per regear box.`,
    `- **81+ Regear Boxes:** ${fees.largeOrderPriceM}M per regear box.`,
    '',
    'These prices do not include the cost of materials inside the regear boxes.',
    '',
    '## 📋 Additional Notes',
    '- Maximum **1 stack** of Respawn Anchors per inventory/hotbar.',
    '- Maximum **1 stack** of End Crystals per inventory/hotbar.',
    '- Maximum **1 stack** of Golden Apples per inventory/hotbar.',
    '- Orders containing Shields, Axes, or Turtle Master Potions may take longer to complete.',
    '',
    '**Available Items:**',
    '- End Crystals',
    '- Obsidian',
    '- Respawn Anchors',
    '- Glowstone',
    '- Golden Apples',
    '- Pickaxes',
    '- Swords',
    '- Ender Pearls',
    '- Experience Bottles',
    '- Totems of Undying',
    '',
    '## 💰 Refund Policy',
    `If your order has not been started within 48 hours of payment, you may request a refund. However, a **${fees.refundFeePercent}% fee** will be deducted from your refund.`,
    '',
    '**Once your regear boxes have been made, NO refunds will be issued.**',
    '',
    '### WE NEVER GO FIRST',
    '### Create a `Regear Service` ticket in <#1504949441650622575> to purchase.',
    '',
    '**<@&1528495941328441456>**',
    '',
    '**You must pay all taxes and fees. We must receive the full amount without any deductions.**',
  ].join('\n');
}

export const data = new SlashCommandBuilder()
  .setName('regear-update')
  .setDescription('Edit Regear Service per-box prices and refund fee')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);

export async function execute(interaction, guildConfig, client) {
  const { buildShulkerUpdateModal } = await import('../../interactions/modals/shulker_update_modal.js');
  const fees = await getLatestUpdateDataFast(client, interaction.guildId, 'shulkerServiceFees', DEFAULT_SHULKER_FEES);
  await interaction.showModal(buildShulkerUpdateModal(normalizeShulkerFees(fees)));
}

export async function postShulkerService(client, guildId, rawFees) {
  const fees = normalizeShulkerFees(rawFees);
  const channel = await client.channels.fetch(SHULKER_UPDATE_CHANNEL_ID).catch(() => null);
  if (!channel || !channel.guild || channel.guild.id !== guildId || typeof channel.send !== 'function') {
    throw new Error('The configured Regear Service update channel is unavailable in this server.');
  }
  const state = await getUpdateState(client, guildId);
  const content = formatShulkerServiceMessage(fees);

  return upsertUpdateMessage({
    client,
    channel,
    content,
    matches: message => /^# Inv\/Hotbar (?:shulker maker|regear) service(?:\r?\n|$)/i.test(message.content || ''),
    previousMessageIds: [state.shulkerServiceMessageId],
    label: 'regear service',
    onSaved: async message => {
      const saved = await setUpdateState(client, guildId, {
        shulkerServiceFees: fees,
        shulkerServiceMessageId: message.id,
        shulkerServiceChannelId: channel.id,
      });
      if (!saved) throw new Error('The service post was updated, but the fees could not be saved to persistent storage.');
    },
  });
}

export default { data, execute };
