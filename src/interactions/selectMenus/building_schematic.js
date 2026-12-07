import { getBuildingDraft, setBuildingDraft, BUILDING_SESSION_EXPIRED } from '../../utils/buildingDrafts.js';
import { ticketCancelRow } from '../../utils/ticketEphemeral.js';
import { ActionRowBuilder, FileUploadBuilder, LabelBuilder, ModalBuilder, StringSelectMenuBuilder, StringSelectMenuOptionBuilder } from 'discord.js';

function areaMenu(schematic, sessionId) {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`building_area:${schematic}:${sessionId}`)
      .setPlaceholder('Do you have an area dug out?')
      .addOptions(
        new StringSelectMenuOptionBuilder().setLabel('Yes').setDescription('I already have an area ready').setValue('yes').setEmoji('✅'),
        new StringSelectMenuOptionBuilder().setLabel('No').setDescription('I need the area handled').setValue('no').setEmoji('❌')
      )
  );
}

export default { name: 'building_schematic', async execute(interaction,client,args) {
  const sessionId = args?.at(-1);
  const draft = getBuildingDraft(interaction.guildId, interaction.user.id, sessionId);
  if (!draft || draft.completing) return interaction.reply({ content: BUILDING_SESSION_EXPIRED, ephemeral: true });

  const value = interaction.values?.[0];
  if (!['yes', 'no'].includes(value)) {
    return interaction.reply({ content: '❌ Invalid schematic selection.', ephemeral: true });
  }

  setBuildingDraft(interaction.guildId, interaction.user.id, sessionId, { hasSchematic: value === 'yes', schematicUrl: undefined, schematicName: undefined, schematicSize: undefined });

  if (value === 'yes') {
    const fileUpload = new FileUploadBuilder()
      .setCustomId('schematic_upload')
      .setMinValues(1)
      .setMaxValues(1)
      .setRequired(true);

    const uploadLabel = new LabelBuilder()
      .setLabel('Upload your schematic')
      .setDescription('Upload a .litematic for auto preview; other formats can still be shared with staff.')
      .setFileUploadComponent(fileUpload);

    const modal = new ModalBuilder()
      .setCustomId(`ticket_form:building_services:building_schematic_upload:${sessionId}`)
      .setTitle('Upload a Schematic')
      .addLabelComponents(uploadLabel);

    return interaction.showModal(modal);
  }

  await interaction.update({
    content: '### 🏗️ Building Service\n**Do you have a schematic?** No\n\n**Do you have an area dug out?**',
    components: [areaMenu('no',sessionId),ticketCancelRow(`ticket_flow_cancel:building:${sessionId}`)]
  });
} };