import {
  ActionRowBuilder, MessageFlags, ModalBuilder, PermissionFlagsBits,
  TextInputBuilder, TextInputStyle,
} from 'discord.js';
import {
  DEFAULT_SHULKER_FEES,
  postShulkerService,
} from '../../commands/Utility/shulker-update.js';

export function buildShulkerUpdateModal(fees = DEFAULT_SHULKER_FEES) {
  return new ModalBuilder()
    .setCustomId('shulker_update_modal')
    .setTitle('Update Regear Service')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('small_order_price')
          .setLabel('27–54 regear boxes: price per box (M)')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(12)
          .setValue(String(fees.smallOrderPriceM)),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('large_order_price')
          .setLabel('81+ regear boxes: price per box (M)')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(12)
          .setValue(String(fees.largeOrderPriceM)),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('refund_fee')
          .setLabel('Refund deduction (%)')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(6)
          .setValue(String(fees.refundFeePercent)),
      ),
    );
}

function readPriceM(raw, label) {
  const text = String(raw ?? '').trim().replace(/m$/i, '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text) || !Number.isFinite(Number(text))) {
    throw new Error(`${label} must be a non-negative price in millions, such as 6 or 3.`);
  }
  return Number(text);
}

function readPercent(raw, label) {
  const text = String(raw ?? '').trim().replace(/%$/, '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) throw new Error(`${label} must be a number such as 10, 20, or 30.`);
  const value = Number(text);
  if (value < 0 || value > 100) throw new Error(`${label} must be between 0% and 100%.`);
  return value;
}

export default {
  name: 'shulker_update_modal',
  async execute(interaction, client) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({ content: '❌ Manage Server permission is required.', flags: MessageFlags.Ephemeral });
    }
    try {
      const fees = {
        smallOrderPriceM: readPriceM(interaction.fields.getTextInputValue('small_order_price'), '27–54 regear boxes price'),
        largeOrderPriceM: readPriceM(interaction.fields.getTextInputValue('large_order_price'), '81+ regear boxes price'),
        refundFeePercent: readPercent(interaction.fields.getTextInputValue('refund_fee'), 'Refund deduction'),
      };
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await postShulkerService(client, interaction.guildId, fees);
      await interaction.editReply({ content: `✅ Regear Service updated. **27–54:** ${fees.smallOrderPriceM}M per box • **81+:** ${fees.largeOrderPriceM}M per box • **Refund fee:** ${fees.refundFeePercent}%.` });
    } catch (error) {
      const payload = { content: `❌ Regear Service update failed: ${error.message}` };
      if (interaction.deferred || interaction.replied) await interaction.editReply(payload).catch(() => {});
      else await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  },
};
