import { PermissionFlagsBits, ActionRowBuilder, SlashCommandBuilder, StringSelectMenuBuilder, StringSelectMenuOptionBuilder, escapeMarkdown } from 'discord.js';
import { mkdir } from 'fs/promises';
import { addSchematic, listSchematics, MAX_OPTIONS } from '../../services/schematicService.js';
import { postSchematicPanel } from '../../services/schematicPanelService.js';

const SCHEMATIC_POST_CHANNEL_ID = '1555262692896284744';
const MAX_POST_IMAGES = 10;

function isImageAttachment(attachment) {
  if (attachment.contentType) return attachment.contentType.toLowerCase().startsWith('image/');
  return /\.(?:png|jpe?g|gif|webp|avif|bmp)$/i.test(attachment.name || '');
}

export default {
  data: new SlashCommandBuilder()
    .setName('schematic')
    .setDescription('Manage the schematic library')
    .setDMPermission(false)
    .addSubcommand((subcommand) =>
      subcommand.setName('panel').setDescription('Post the schematic download panel')
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('upload')
        .setDescription('Upload a schematic to the library')
        .addStringOption((option) =>
          option.setName('title').setDescription('Name shown in the schematic dropdown').setRequired(true)
        )
        .addAttachmentOption((option) =>
          option.setName('file').setDescription('The schematic file').setRequired(true)
        )
    )
    .addSubcommand((subcommand) =>
      subcommand.setName('remove').setDescription('Remove a schematic from the library')
    )
    .addSubcommand((subcommand) => {
      subcommand.setName('post')
        .setDescription('Post a schematic showcase with credits and images')
        .addStringOption((option) =>
          option.setName('title').setDescription('Title of the schematic').setRequired(true).setMaxLength(160)
        )
        .addStringOption((option) =>
          option.setName('credits').setDescription('Name or text to credit for the schematic').setRequired(true).setMaxLength(200)
        );
      for (let i = 1; i <= MAX_POST_IMAGES; i++) {
        subcommand.addAttachmentOption((option) =>
          option.setName('image' + i).setDescription('Schematic image ' + i).setRequired(i === 1)
        );
      }
      return subcommand;
    }),

  async execute(interaction, _guildConfig, client) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({ content: "❌ You don't have permission to manage schematics.", ephemeral: true });
    }

    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'post') {
      await interaction.deferReply({ ephemeral: true });
      try {
        const title = interaction.options.getString('title', true).trim().replace(/\s+/g, ' ');
        if (!title) return interaction.editReply('❌ Enter a schematic title.');
        const credits = interaction.options.getString('credits', true).trim().replace(/\s+/g, ' ');
        if (!credits) return interaction.editReply('❌ Enter the schematic credits.');
        const images = [];
        for (let i = 1; i <= MAX_POST_IMAGES; i++) {
          const attachment = interaction.options.getAttachment('image' + i, i === 1);
          if (attachment) images.push(attachment);
        }
        if (!images.length || images.some((attachment) => !isImageAttachment(attachment))) {
          return interaction.editReply('❌ Please attach valid images only.');
        }

        const channel = await client.channels.fetch(SCHEMATIC_POST_CHANNEL_ID);
        if (!channel || channel.guildId !== interaction.guildId || typeof channel.send !== 'function') {
          return interaction.editReply('❌ The schematic showcase channel is not available in this server.');
        }

        const content = [
          '# <:cropped_circle_image2:1524074927530184905> Tigers stash <:cropped_circle_image2:1524074927530184905>',
          '## ' + escapeMarkdown(title),
          '> ### (Credits to ' + escapeMarkdown(credits) + ')',
          '',
          '> ***``Taking This Schematic and posting it in your own server without credit will result in immediate blacklist on 10+ servers``***',
        ].join('\n');

        const posted = await channel.send({
          content,
          files: images.map((image) => ({ attachment: image.url, name: image.name })),
          allowedMentions: { parse: [] },
        });
        return interaction.editReply('✅ Schematic posted in <#' + channel.id + '>.' + (posted.url ? '\n' + posted.url : ''));
      } catch (error) {
        return interaction.editReply('❌ Failed to post the schematic: ' + error.message);
      }
    }

    if (subcommand === 'panel') {
      await interaction.deferReply({ ephemeral: true });
      try {
        await postSchematicPanel(client, interaction.channel);
        return interaction.editReply('✅ Schematic panel posted. It will stay at the bottom of this channel.');
      } catch (error) {
        return interaction.editReply('❌ Failed to post the schematic panel: ' + error.message);
      }
    }

    if (subcommand === 'remove') {
      const entries = await listSchematics();

      if (!entries.length) {
        return interaction.reply({
          content: 'There are no schematics in the library to remove.',
          ephemeral: true,
        });
      }

      const options = entries.slice(-MAX_OPTIONS).reverse().map((entry) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(String(entry.title || entry.filename || 'Untitled schematic').slice(0, 100))
          .setDescription(String(entry.filename || 'Schematic file').slice(0, 100))
          .setValue(String(entry.id))
      );

      const menu = new StringSelectMenuBuilder()
        .setCustomId('schematic_remove_select')
        .setPlaceholder('Choose a schematic to remove...')
        .addOptions(options);

      return interaction.reply({
        content: 'Select the schematic you want to remove from the library. This removes it from the download panel.',
        components: [new ActionRowBuilder().addComponents(menu)],
        ephemeral: true,
      });
    }

    const title = interaction.options.getString('title', true).trim();
    const file = interaction.options.getAttachment('file', true);

    await interaction.deferReply({ ephemeral: true });

    try {
      await mkdir('schematic_data/files', { recursive: true });
      const response = await fetch(file.url);
      if (!response.ok) throw new Error('Failed to download the uploaded attachment.');

      const buffer = Buffer.from(await response.arrayBuffer());
      const entry = await addSchematic({
        title,
        filename: file.name,
        buffer,
        uploadedBy: interaction.user.id,
      });

      return interaction.editReply('✅ Added **' + entry.title + '** to the schematic panel.');
    } catch (error) {
      return interaction.editReply('❌ Failed to save the schematic: ' + error.message);
    }
  },
};
