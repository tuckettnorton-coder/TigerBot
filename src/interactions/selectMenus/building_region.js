import { getBuildingDraft, BUILDING_SESSION_EXPIRED } from '../../utils/buildingDrafts.js';
import { ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
export default { name:'building_region', async execute(interaction,client,args) {
  const sessionId = args?.at(-1);
  const draft = getBuildingDraft(interaction.guildId, interaction.user.id, sessionId);
  if (!draft || draft.completing) return interaction.reply({ content: BUILDING_SESSION_EXPIRED, ephemeral: true });

  const schematic=args?.[0], good=args?.[1], region=interaction.values?.[0]; if(!['yes','no'].includes(schematic)||!['yes','no'].includes(good)||!['west','east','ocean','asia','europe','none'].includes(region)) return interaction.reply({content:'❌ Invalid building region selection.',ephemeral:true});
  const modal=new ModalBuilder().setCustomId(`ticket_form:building_services:final:${schematic}:no:yes:${good}:${region}:${sessionId}`).setTitle('Building Service').addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('confirm').setLabel('Ready to create ticket?').setStyle(TextInputStyle.Short).setValue('Yes').setRequired(true)));
  await interaction.showModal(modal);
} };
