import { getBuildingDraft, BUILDING_SESSION_EXPIRED } from '../../utils/buildingDrafts.js';
import { ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
export default { name:'building_dig', async execute(interaction,client,args) {
  const sessionId = args?.at(-1);
  const draft = getBuildingDraft(interaction.guildId, interaction.user.id, sessionId);
  if (!draft || draft.completing) return interaction.reply({ content: BUILDING_SESSION_EXPIRED, ephemeral: true });

  const schematic=args?.[0], dig=interaction.values?.[0]; if(!['yes','no'].includes(schematic)||!['yes','no'].includes(dig)) return interaction.reply({content:'❌ Invalid digging selection.',ephemeral:true});
  if(dig==='no') { const modal=new ModalBuilder().setCustomId(`ticket_form:building_services:final:${schematic}:no:no:none:none:${sessionId}`).setTitle('Building Service').addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('ign').setLabel('IGN').setStyle(TextInputStyle.Short).setPlaceholder('Your Minecraft username').setRequired(true))); return interaction.showModal(modal); }
  const modal=new ModalBuilder().setCustomId(`ticket_form:building_services:digstart:${schematic}:${sessionId}`).setTitle('Digging Area').addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('area_size').setLabel('Area size (width x length x height)').setStyle(TextInputStyle.Short).setPlaceholder('100 × 10 × 50 or 100 10 50').setRequired(true)),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('ign').setLabel('IGN').setStyle(TextInputStyle.Short).setPlaceholder('Your Minecraft username').setRequired(true)),
  ); await interaction.showModal(modal);
} };
