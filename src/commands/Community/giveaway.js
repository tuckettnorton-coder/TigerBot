import { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } from 'discord.js';
import { getGuildGiveaways } from '../../utils/giveaways.js';
import { listGiveaways, manageGiveaway, startGiveaway } from '../../services/giveawayActions.js';

export { giveawayCommands as globalCommands } from '../../services/giveawayCommands.js';

export default {
  useDiscordCommandPermissions: true,
  data: new SlashCommandBuilder()
    .setName('giveaway')
    .setDescription('Create and manage giveaways')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand(s => s.setName('start').setDescription('Start a giveaway')
      .addStringOption(o => o.setName('duration').setDescription('30s, 10m, 2h, 1d, or 1w').setRequired(true))
      .addStringOption(o => o.setName('prize').setDescription('Giveaway prize').setRequired(true))
      .addIntegerOption(o => o.setName('winners').setDescription('Number of winners').setMinValue(1).setMaxValue(20).setRequired(true))
      .addChannelOption(o => o.setName('channel').setDescription('Giveaway channel').setRequired(false))
      .addStringOption(o => o.setName('description').setDescription('Optional description').setRequired(false)))
    .addSubcommand(s => s.setName('end').setDescription('End a giveaway').addStringOption(o => o.setName('message_id').setDescription('Giveaway message ID').setRequired(true)))
    .addSubcommand(s => s.setName('reroll').setDescription('Reroll a giveaway').addStringOption(o => o.setName('message_id').setDescription('Giveaway message ID').setRequired(true)))
    .addSubcommand(s => s.setName('list').setDescription('List active giveaways'))
    .addSubcommand(s => s.setName('delete').setDescription('Delete an existing giveaway')),

  async execute(interaction, config, client) {
    const sub = interaction.options.getSubcommand();
    if (sub === 'start') return startGiveaway(interaction, {
      duration: interaction.options.getString('duration'), prize: interaction.options.getString('prize'),
      winners: interaction.options.getInteger('winners'), channel: await interaction.options.getChannel('channel') || interaction.channel,
      description: interaction.options.getString('description'),
    });
    if (sub === 'list') return listGiveaways(interaction);
    if (sub === 'delete') {
      const giveaways = await getGuildGiveaways(client, interaction.guildId);
      const available = giveaways.filter(g => !g.ended);
      if (!available.length) return interaction.reply({content:'There are no active giveaways to delete.', flags:MessageFlags.Ephemeral});
      const { StringSelectMenuBuilder, ActionRowBuilder } = await import('discord.js');
      const menu = new StringSelectMenuBuilder()
        .setCustomId('giveaway_delete_select')
        .setPlaceholder('Select a giveaway to delete')
        .addOptions(available.slice(0,25).map(g => ({
          label: String(g.prize || 'Giveaway').slice(0,100),
          description: ('Delete giveaway in ' + (g.channelId ? '#' + g.channelId : 'unknown channel')).slice(0,100),
          value: g.id
        })));
      const reply = await interaction.reply({
        content: 'Select the giveaway you want to delete. It will be completely removed.',
        components: [new ActionRowBuilder().addComponents(menu)],
        flags: MessageFlags.Ephemeral,
        fetchReply: true
      });
      const collector = reply.createMessageComponentCollector({time: 60000, filter: i => i.user.id === interaction.user.id});
      collector.on('collect', async i => {
        const selected = available.find(g => g.id === i.values[0]);
        if (!selected) return i.update({content:'Giveaway not found.', components:[]});
        await i.deferUpdate();
        const result = await manageGiveaway(client, interaction.guildId, selected.messageId, 'delete');
        await i.editReply({ content: result, components: [] });
        collector.stop();
      });
      collector.on('end', async (_, reason) => {
        if (reason === 'time') await interaction.editReply({content:'Giveaway delete selection expired.', components:[]}).catch(() => null);
      });
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const id = interaction.options.getString('message_id');
    return interaction.editReply(await manageGiveaway(client, interaction.guildId, id, sub));
  }
};
