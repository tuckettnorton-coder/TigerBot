import { BOOSTER_ONLY, DOWNLOAD_ID, isAdmin, hasBoosterRole, listBoostSchematics, boostMenu, getBoostPanel } from '../../services/boostSchematicService.js';

export default {
  name: 'boost_schematic_browse',
  async execute(interaction, client) {
    await interaction.deferReply({ ephemeral: true });
    try {
      if (!isAdmin(interaction) && !await hasBoosterRole(interaction)) return interaction.editReply(BOOSTER_ONLY);
      const panel = await getBoostPanel(client, interaction.guildId, interaction.channelId);
      if (!panel?.enabled) return interaction.editReply('This booster schematic panel is no longer active.');
      const entries = await listBoostSchematics(client, interaction.guildId);
      if (!entries.length) return interaction.editReply('No booster schematics have been uploaded yet.');
      return interaction.editReply({ content: 'Pick a booster schematic:', components: [boostMenu(entries, DOWNLOAD_ID)] });
    } catch (error) {
      console.error('Booster schematic browse failed:', error);
      return interaction.editReply('❌ Could not open the booster schematic library. Please try again.');
    }
  },
};
