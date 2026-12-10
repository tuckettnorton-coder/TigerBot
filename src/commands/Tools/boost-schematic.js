import { SlashCommandBuilder, PermissionFlagsBits, ChannelType } from 'discord.js';
import { addBoostSchematic, listBoostSchematics, boostMenu, postBoostPanel, removeBoostPanel, isAdmin, REMOVE_ID } from '../../services/boostSchematicService.js';

export default {
  slashOnly: true,
  data: new SlashCommandBuilder()
    .setName('boost-schematic')
    .setDescription('Manage the exclusive server booster schematic library')
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommandGroup(group => group.setName('panel').setDescription('Manage the sticky booster panel')
      .addSubcommand(sub => sub.setName('post').setDescription('Post the sticky booster schematic panel'))
      .addSubcommand(sub => sub.setName('remove').setDescription('Remove the booster panel and disable its sticky')))
    .addSubcommand(sub => sub.setName('upload').setDescription('Upload a booster schematic')
      .addStringOption(option => option.setName('title').setDescription('Name in the dropdown').setRequired(true).setMaxLength(100))
      .addAttachmentOption(option => option.setName('file').setDescription('The schematic file').setRequired(true)))
    .addSubcommand(sub => sub.setName('remove').setDescription('Delete a schematic from the booster library')),

  async execute(interaction, guildConfig, client) {
    if (!isAdmin(interaction)) return interaction.reply({ content: '❌ Only administrators can manage booster schematics.', ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    try {
      const group = interaction.options.getSubcommandGroup(false);
      const sub = interaction.options.getSubcommand();
      if (group === 'panel') {
        const channel = interaction.channel;
        if (channel?.type !== ChannelType.GuildText && channel?.type !== ChannelType.GuildAnnouncement) {
          return interaction.editReply('❌ Run this command in a server text channel.');
        }
        if (sub === 'post') {
          const permissions = channel.permissionsFor(interaction.guild.members.me);
          if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ReadMessageHistory])) {
            return interaction.editReply('❌ TigerBot needs View Channel, Send Messages, Embed Links and Read Message History here.');
          }
          await postBoostPanel(client, channel);
          return interaction.editReply('✅ Booster schematic panel posted. It will stay at the bottom of this channel.');
        }
        const removed = await removeBoostPanel(client, channel);
        return interaction.editReply(removed ? '✅ Booster schematic panel removed and sticky disabled. Uploaded schematics were kept.' : 'No booster schematic panel is active in this channel.');
      }
      if (sub === 'remove') {
        const entries = await listBoostSchematics(client, interaction.guildId);
        if (!entries.length) return interaction.editReply('No booster schematics to remove.');
        return interaction.editReply({ content: 'Choose a booster schematic to delete:', components: [boostMenu(entries, REMOVE_ID)] });
      }
      const title = interaction.options.getString('title', true).trim();
      if (!title) return interaction.editReply('❌ Enter a schematic title.');
      const file = interaction.options.getAttachment('file', true);
      const response = await fetch(file.url);
      if (!response.ok) throw new Error('Could not download the uploaded attachment.');
      const buffer = Buffer.from(await response.arrayBuffer());
      const entry = await addBoostSchematic(client, interaction.guildId, { title, filename: file.name, buffer, uploadedBy: interaction.user.id });
      return interaction.editReply('✅ Added **' + entry.title + '** to the booster schematic library.');
    } catch (error) {
      console.error('Booster schematic command failed:', error);
      return interaction.editReply('❌ Could not complete the booster schematic action. Check the bot permissions and storage, then try again.');
    }
  },
};
