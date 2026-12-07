import { getBuildingDraft, BUILDING_SESSION_EXPIRED } from '../../utils/buildingDrafts.js';
import { ticketCancelRow } from '../../utils/ticketEphemeral.js';
import { ActionRowBuilder, ModalBuilder, StringSelectMenuBuilder, StringSelectMenuOptionBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
export default { name:'building_area', async execute(interaction,client,args) {
  const sessionId = args?.at(-1);
  const draft = getBuildingDraft(interaction.guildId, interaction.user.id, sessionId);
  if (!draft || draft.completing) return interaction.reply({ content: BUILDING_SESSION_EXPIRED, ephemeral: true });

  const schematic=args?.[0], area=interaction.values?.[0]; if(!['yes','no'].includes(schematic)||!['yes','no'].includes(area)) return interaction.reply({content:'❌ Invalid building selection.',ephemeral:true});
  if(area==='yes') { const modal=new ModalBuilder().setCustomId(`ticket_form:building_services:final:${schematic}:yes:no:none:none:${sessionId}`).setTitle('Building Service').addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('ign').setLabel('IGN').setStyle(TextInputStyle.Short).setPlaceholder('Your Minecraft username').setRequired(true))); return interaction.showModal(modal); }
  await interaction.update({content:'### ⛏️ Area Digging\n**Do you want us to dig out the area?**',components:[new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`building_dig:${schematic}:${sessionId}`).setPlaceholder('Do you want us to dig it out?').addOptions(new StringSelectMenuOptionBuilder().setLabel('Yes').setDescription('We will dig/clear the area').setValue('yes').setEmoji('⛏️'),new StringSelectMenuOptionBuilder().setLabel('No').setDescription('Do not include digging').setValue('no').setEmoji('❌'))),ticketCancelRow(`ticket_flow_cancel:building:${sessionId}`)]});
} };
