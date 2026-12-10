import { AttachmentBuilder } from 'discord.js';
import { BOOSTER_ONLY, DOWNLOAD_ID, REMOVE_ID, isAdmin, hasBoosterRole, listBoostSchematics, readBoostSchematic, removeBoostSchematic, boostMenu, getBoostPanel } from '../../services/boostSchematicService.js';

async function changePage(interaction, client, customId, value) {
  const entries = await listBoostSchematics(client, interaction.guildId);
  if (!entries.length) return interaction.editReply({ content: 'No booster schematics are available.', components: [] });
  return interaction.editReply({ components: [boostMenu(entries, customId, Number(value.slice(5)) || 0)] });
}

export default [
  {
    name: DOWNLOAD_ID,
    async execute(interaction, client) {
      await interaction.deferUpdate();
      try {
        const admin = isAdmin(interaction);
        const booster = await hasBoosterRole(interaction);
        if (!admin && !booster) return interaction.editReply({ content: BOOSTER_ONLY, components: [] });
        const panel = await getBoostPanel(client, interaction.guildId, interaction.channelId);
        if (!panel?.enabled) return interaction.editReply({ content: 'This booster schematic panel is no longer active.', components: [] });
        const id = interaction.values[0];
        if (id?.startsWith('page:')) return changePage(interaction, client, DOWNLOAD_ID, id);
        // Administrators may browse and select, but the file itself is exclusive to the specified role.
        if (!booster) {
          const entry = (await listBoostSchematics(client, interaction.guildId)).find(item => item.id === id);
          return interaction.followUp({ content: entry ? 'Selected **' + entry.title + '**. ' + BOOSTER_ONLY : 'That schematic is no longer available.', ephemeral: true });
        }
        const entry = await readBoostSchematic(client, interaction.guildId, id);
        if (!entry) return interaction.followUp({ content: 'That schematic is no longer available.', ephemeral: true });
        if (!await hasBoosterRole(interaction)) return interaction.editReply({ content: BOOSTER_ONLY, components: [] });
        return interaction.followUp({ content: '**' + entry.title + '**', files: [new AttachmentBuilder(entry.buffer, { name: entry.filename })], ephemeral: true });
      } catch (error) {
        console.error('Booster schematic download failed:', error);
        return interaction.followUp({ content: '❌ Could not access that schematic. Please try again.', ephemeral: true });
      }
    },
  },
  {
    name: REMOVE_ID,
    async execute(interaction, client) {
      await interaction.deferUpdate();
      try {
        if (!isAdmin(interaction)) return interaction.editReply({ content: '❌ Only administrators can remove booster schematics.', components: [] });
        const id = interaction.values[0];
        if (id?.startsWith('page:')) return changePage(interaction, client, REMOVE_ID, id);
        const entry = await removeBoostSchematic(client, interaction.guildId, id);
        return interaction.editReply({ content: entry ? '🗑️ Removed **' + entry.title + '** from the booster library.' : 'That schematic is no longer available.', components: [] });
      } catch (error) {
        console.error('Booster schematic removal failed:', error);
        return interaction.editReply({ content: '❌ Could not remove the booster schematic. Please try again.', components: [] });
      }
    },
  },
];
