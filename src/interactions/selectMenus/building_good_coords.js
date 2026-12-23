import { getBuildingDraft, BUILDING_SESSION_EXPIRED } from '../../utils/buildingDrafts.js';
import { ticketCancelRow } from '../../utils/ticketEphemeral.js';
import { ActionRowBuilder, StringSelectMenuBuilder, StringSelectMenuOptionBuilder } from 'discord.js';
export default { name:'building_good_coords', async execute(interaction,client,args) {
  const sessionId = args?.at(-1);
  const draft = getBuildingDraft(interaction.guildId, interaction.user.id, sessionId);
  if (!draft || draft.completing) return interaction.reply({ content: BUILDING_SESSION_EXPIRED, ephemeral: true });

  const schematic=args?.[0], good=interaction.values?.[0]; if(!['yes','no'].includes(schematic)||!['yes','no'].includes(good)) return interaction.reply({content:'❌ Invalid digging selection.',ephemeral:true});
  await interaction.update({content:'### ⛏️ Area Digging\n**Do you want a certain region?**',components:[new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`building_region:${schematic}:${good}:${sessionId}`).setPlaceholder('Select a Donut SMP region').addOptions(new StringSelectMenuOptionBuilder().setLabel('West').setDescription('Donut SMP West').setValue('west').setEmoji('🌎'),new StringSelectMenuOptionBuilder().setLabel('East').setDescription('Donut SMP East').setValue('east').setEmoji('🌎'),new StringSelectMenuOptionBuilder().setLabel('Oceania').setDescription('Donut SMP Oceania').setValue('ocean').setEmoji('🌎'),new StringSelectMenuOptionBuilder().setLabel('Asia').setDescription('Donut SMP Asia').setValue('asia').setEmoji('🌏'),new StringSelectMenuOptionBuilder().setLabel('Europe').setDescription('Donut SMP Europe').setValue('europe').setEmoji('🌍'),new StringSelectMenuOptionBuilder().setLabel('None').setDescription('No specific region').setValue('none').setEmoji('❌'))),ticketCancelRow(`ticket_flow_cancel:building:${sessionId}`)]});
} };
