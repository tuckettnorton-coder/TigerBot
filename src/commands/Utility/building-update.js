import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url';
import { getUpdateState, setUpdateState, getLatestUpdateData } from '../../utils/updateState.js';
import { upsertUpdateMessage } from '../../utils/updateMessage.js';
import { withUpdatePostLock } from '../../utils/updatePostLock.js';
import { BUILDER_TICKET_STAFF_ROLE_ID } from '../../config/ticketTypes.js';
import { parseAmount, formatResult } from '../../utils/calculator.js';
const __filename=fileURLToPath(import.meta.url); const __dirname=path.dirname(__filename);
export const BUILDING_PRICE_CHANNEL_ID='1513625388503535657'; export const BUILDING_TICKET_CHANNEL_ID='1504949441650622575'; export const BUILDING_BUILDER_ROLE_ID='1517213500655796265';
const DATA_FILE=path.join(__dirname,'buildingPrices.json'); const MESSAGE_FILE=path.join(__dirname,'buildingPriceMessage.json');
const DEFAULT_DATA={under200:'9M',over200:'7M',farmMultiplierDays:'3',notes:'Digging or clearing the area is NOT included.',refundPolicy:'If you have paid and the project **has not been started**, you may request a refund. However, a **10% fee** will be deducted from your refund.\n\nOnce the project **has been started, no refunds will be issued.**',rules:'- Only <@&1584402962455724052> are allowed to build. Do not ask regular staff to build for you.\n- All payments must go through <@1389750140213919856>. **Never pay a builder directly.**\n- If you pay a builder directly and get scammed, we are **not responsible.**\n- Please do not ping staff for updates. We’ll let you know when your build is finished.\n- When your build is complete, please leave a vouch in <#1505055376188506163>. ❤️',ticket:'Make a `Building Service` <#1504949441650622575> To Buy <@&1517213500655796265>' };
// Only update the authorized-builders rule, never other mentions such as the ticket instruction.
export function normalizeBuildingBuilderRule(text) {
  if (typeof text !== 'string') return text;
  return text.replace(/^(- Only )<@&\d+>(?:[ \t]+<@&\d+>)*( are allowed to build\.)/m,
    (_, prefix, suffix) => `${prefix}<@&${BUILDER_TICKET_STAFF_ROLE_ID}>${suffix}`);
}
export function normalizeBuildingPriceData(data) {
  return { ...data, rules: normalizeBuildingBuilderRule(data.rules) };
}
export function loadBuildingPrices(){try{return normalizeBuildingPriceData({...DEFAULT_DATA,...JSON.parse(fs.readFileSync(DATA_FILE,'utf8'))});}catch{return {...DEFAULT_DATA};}}
function save(data){fs.writeFileSync(DATA_FILE,`${JSON.stringify(data,null,2)}\n`,'utf8');} function loadMessageId(){try{return JSON.parse(fs.readFileSync(MESSAGE_FILE,'utf8')).messageId||null;}catch{return null;}} function saveMessageId(id){fs.writeFileSync(MESSAGE_FILE,`${JSON.stringify({messageId:id},null,2)}\n`,'utf8');}
export function formatBuildingPriceMessage(data){
  const farmDays = Number(data.farmMultiplierDays) || 3;
  const farmExampleTotal = 100_000_000 * farmDays;
  const under200ExampleTotal = 5_000_000 + (parseAmount(data.under200) ?? 0);
  return [
    '# 🏗️ **Building Services**',
    '',
    'Want a **farm, stash, or custom build?**',
    'Open a ticket to get started.',
    '',
    '## 💰 **Pricing for Non-Farms**',
    '',
    '### **Builds Under 200M AH Value**',
    `> **+${data.under200}** for every **5M** of the AH price.`,
    `> **Example:** 5M AH → **${formatResult(under200ExampleTotal)} Total**`,
    '',
    '### **Builds Worth 201M+ AH Value**',
    `> **${data.over200}** for every **5M** of the AH price.`,
    '',
    '## 🌾 **Farm Pricing**',
    `Farm builds cost **1×** the amount the farm makes in ${farmDays} days.`,
    `> **Example:** If a farm makes 100M per day, the build will cost **${farmExampleTotal / 1_000_000}M**.`,
    '',
    `> ⚠️ **${data.notes}**`,
    '',
    '## 💰 **Refund Policy**',
    data.refundPolicy,
    '',
    '## 📌 **Rules**',
    normalizeBuildingBuilderRule(data.rules),
    '',
    `### ${data.ticket}`,
    '<@&1528495941328441456>',
    '',
    'You must pay all taxes and fees. We must receive the full amount with nothing taken out.'
  ].join('\n');
}
export const data=new SlashCommandBuilder().setName('building-update').setDescription('Update the building service prices and information').setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);
export async function execute(interaction, guildConfig, client){const {buildBuildingPriceModal}=await import('../../interactions/modals/building_update_modal.js');const saved=await getLatestUpdateData(client,interaction.guildId,'buildingPrices',null);await interaction.showModal(buildBuildingPriceModal(normalizeBuildingPriceData(saved||loadBuildingPrices())));} export default {data,execute}; export function persistBuildingPrices(data){save(normalizeBuildingPriceData(data));}
export async function postBuildingPrices(client, data) {
  data = normalizeBuildingPriceData(data);
  const channel = await client.channels.fetch(BUILDING_PRICE_CHANNEL_ID).catch(() => null);
  if (!channel || typeof channel.send !== 'function') {
    throw new Error(`Building price channel ${BUILDING_PRICE_CHANNEL_ID} is not a sendable channel.`);
  }

  const state = await getUpdateState(client, channel.guild.id);
  const messageContent = formatBuildingPriceMessage(data);
  await upsertUpdateMessage({
    client,
    channel,
    content: messageContent,
    matches: (message) => (message.content || '').includes('# 🏗️ **Building Services**'),
    previousMessageIds: [state.buildingPriceMessageId, loadMessageId()],
    label: 'building prices',
    onSaved: async (message) => {
      saveMessageId(message.id);
      await setUpdateState(client, channel.guild.id, {
        buildingPriceMessageId: message.id,
        buildingPriceChannelId: channel.id,
        buildingPrices: data,
        buildingPriceMessage: messageContent,
      });
    },
  });
}


// Repair the existing bot-owned post in place on startup. Do not repost, ping,
// or regenerate it from defaults; saved pricing and all other text stay intact.
export async function migrateBuildingBuilderRole(client) {
  const channel = await client.channels.fetch(BUILDING_PRICE_CHANNEL_ID).catch(() => null);
  if (!client.user?.id || !channel?.messages?.fetch || !channel.guild?.id) return false;
  return withUpdatePostLock(channel.id, async () => {
    const state = await getUpdateState(client, channel.guild.id);
    const matches = message => message?.author?.id === client.user.id &&
      (message.content || '').startsWith('# 🏗️ **Building Services**');
    let message = null;
    for (const id of new Set([state.buildingPriceMessageId, loadMessageId()].filter(Boolean))) {
      const candidate = await channel.messages.fetch(id).catch(() => null);
      if (matches(candidate)) { message = candidate; break; }
    }
    if (!message) {
      const recent = await channel.messages.fetch({ limit: 100 }).catch(() => null);
      message = recent ? [...recent.values()].find(matches) : null;
    }

    let changed = false;
    const patch = {};
    if (message) {
      const content = normalizeBuildingBuilderRule(message.content);
      if (content !== message.content) {
        await message.edit({ content, allowedMentions: { parse: [] } });
        patch.buildingPriceMessageId = message.id;
        patch.buildingPriceMessage = content;
        changed = true;
      }
    }
    if (state.buildingPrices && typeof state.buildingPrices.rules === 'string') {
      const data = normalizeBuildingPriceData(state.buildingPrices);
      if (data.rules !== state.buildingPrices.rules) patch.buildingPrices = data;
    }
    if (!patch.buildingPriceMessage && typeof state.buildingPriceMessage === 'string') {
      const content = normalizeBuildingBuilderRule(state.buildingPriceMessage);
      if (content !== state.buildingPriceMessage) patch.buildingPriceMessage = content;
    }
    if (Object.keys(patch).length) await setUpdateState(client, channel.guild.id, patch);
    return changed;
  });
}
