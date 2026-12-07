import { getBuildingDraft, setBuildingDraft, BUILDING_SESSION_EXPIRED } from '../../utils/buildingDrafts.js';
import { ticketCancelRow } from '../../utils/ticketEphemeral.js';
import { ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, StringSelectMenuBuilder, StringSelectMenuOptionBuilder } from 'discord.js';
function schematicMenu(sessionId){return new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`building_schematic:${sessionId}`).setPlaceholder('Do you have a schematic?').addOptions(new StringSelectMenuOptionBuilder().setLabel('Yes').setDescription('I have a schematic').setValue('yes').setEmoji('✅'),new StringSelectMenuOptionBuilder().setLabel('No').setDescription('I do not have a schematic').setValue('no').setEmoji('❌')));}
export default { name:'building_farm', async execute(interaction,client,args){
  const sessionId = args?.at(-1);
  const draft = getBuildingDraft(interaction.guildId, interaction.user.id, sessionId);
  if (!draft || draft.completing) return interaction.reply({ content: BUILDING_SESSION_EXPIRED, ephemeral: true });

 const value=interaction.values?.[0];
 if(!['yes','no'].includes(value))return interaction.reply({content:'❌ Invalid farm selection.',ephemeral:true});
 if(value==='no'){setBuildingDraft(interaction.guildId,interaction.user.id,sessionId,{isFarm:false,priceInput:undefined});return interaction.update({content:'### 🏗️ Building Service\n**Do you have a schematic?**',components:[schematicMenu(sessionId),ticketCancelRow(`ticket_flow_cancel:building:${sessionId}`)]});}
 const modal=new ModalBuilder().setCustomId(`ticket_form:building_services:value:yes:${sessionId}`).setTitle('Farm Earnings').addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('value').setLabel('Farm earnings per day').setStyle(TextInputStyle.Short).setPlaceholder('Example: 100M').setRequired(true)));
 await interaction.showModal(modal);
} };