import { SlashCommandBuilder, PermissionFlagsBits, ChannelType, EmbedBuilder } from 'discord.js';

export default {
  data: new SlashCommandBuilder()
    .setName('message')
    .setDescription('Send a message to a selected channel.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages.toString())
    .addChannelOption(option =>
      option
        .setName('channel')
        .setDescription('The channel where the message will be sent.')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        .setRequired(true)
    )
    .addStringOption(option =>
      option
        .setName('message')
        .setDescription('The message to send.')
        .setMaxLength(6000)
        .setRequired(true)
    )
    .addStringOption(option =>
      option
        .setName('format')
        .setDescription('Choose a panel or a normal text message.')
        .addChoices(
          { name: 'Panel', value: 'panel' },
          { name: 'No Panel', value: 'plain' },
        )
        .setRequired(false)
    ),

  async execute(interaction) {
    const channel = interaction.options.getChannel('channel', true);
    const message = interaction.options.getString('message', true);
    const panel = interaction.options.getString('format') === 'panel';

    if (!channel.isTextBased() || !channel.isSendable()) {
      return interaction.reply({
        content: '❌ I cannot send messages to that channel.',
        ephemeral: true,
      });
    }

    const limit = panel ? 4096 : 2000;
    if (message.length > limit) {
      return interaction.reply({
        content: `❌ ${panel ? 'Panel' : 'No Panel'} messages cannot exceed ${limit.toLocaleString('en-US')} characters.`,
        ephemeral: true,
      });
    }

    try {
      await channel.send({
        ...(panel
          ? { embeds: [new EmbedBuilder().setColor(0xf59e0b).setDescription(message)] }
          : { content: message }),
        allowedMentions: { parse: ['users', 'roles', 'everyone'] },
      });

      return interaction.reply({
        content: `✅ Message sent to <#${channel.id}>.`,
        ephemeral: true,
      });
    } catch (error) {
      return interaction.reply({
        content: '❌ I could not send the message. Make sure I have View Channel and Send Messages permissions there.',
        ephemeral: true,
      });
    }
  },
};
