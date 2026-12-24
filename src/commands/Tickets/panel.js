import {
  ActionRowBuilder,
  ContainerBuilder,
  MessageFlags,
  SeparatorBuilder,
  TextDisplayBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
} from 'discord.js';
import { TICKET_TYPES } from '../../config/ticketTypes.js';
import { ensureTicketInfrastructure } from '../../services/ticketService.js';

// Keep the public menu order independent of the ticket definitions. Future
// public ticket types appear at the end; bot-only tickets remain separate.
const TICKET_PANEL_ORDER = [
  'support',
  'buying_selling_spawners',
  'digging_services',
  'building_services',
  'shulker_service',
  'claim_giveaway',
  'sponsor_giveaway',
  'clip_farm_request',
  'report_staff',
  'middleman',
  'advertisement',
];
const TICKET_PANEL_RANK = new Map(TICKET_PANEL_ORDER.map((id, index) => [id, index]));

function publicTicketEntries() {
  return Object.entries(TICKET_TYPES)
    .filter(([, ticket]) => !ticket.botOnly)
    .sort(([left], [right]) =>
      (TICKET_PANEL_RANK.get(left) ?? TICKET_PANEL_ORDER.length) -
      (TICKET_PANEL_RANK.get(right) ?? TICKET_PANEL_ORDER.length));
}

const TICKET_PANEL_DESCRIPTION = [
  'Please select the category that best describes your request from the dropdown below. This will open a private ticket channel for you and our staff.',
  '**Read the rules before opening a ticket.**',
].join('\n');

const TICKET_PANEL_RULES = [
  '**Ticket Rules:**',
  '1.  Be respectful to staff and other players.',
  '2.  Do not spam or flood the ticket with messages.',
  '3.  Provide clear and concise information about your issue.',
  '4.  Follow any instructions given by staff.',
  '5.  Do not share personal information in the ticket.',
  '6.  Tickets may be closed if inactive for a period of time.',
  '7.  Abusing the ticket system may result in penalties.',
  '8.  If you ping staff more than once, your ticket will get closed and if its a giveaway ticket you **WONT** get paid!',
].join('\n');

export default {
  data: new SlashCommandBuilder()
    .setName('panel')
    .setDescription('Manage the TigerBot ticket panel')
    .setDMPermission(false)
    .addSubcommand((sub) => sub.setName('post').setDescription('Post the Tiger Market ticket selection panel'))
    .addSubcommandGroup((group) => group.setName('bot').setDescription('Bot services ticket panel')
      .addSubcommand((sub) => sub.setName('post').setDescription('Post the Bot Support and Custom Bot panel'))),

  async execute(interaction) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      await interaction.reply({ content: 'You need Manage Server to post the ticket panel.', ephemeral: true });
      return;
    }

    const subcommand = interaction.options.getSubcommand();
    const group = interaction.options.getSubcommandGroup(false);
    if (group === 'bot' && subcommand === 'post') {
      await interaction.deferReply({ ephemeral: true });
      try {
        const { postBotServicesPanel } = await import('../Utility/bot-services-update.js');
        const posted = await postBotServicesPanel(interaction.client, interaction.guildId);
        await interaction.editReply('✅ Bot services pricing and ticket dropdown posted in <#' + posted.channel.id + '>.');
      } catch (error) {
        await interaction.editReply('❌ Bot services panel failed: ' + error.message).catch(() => {});
      }
      return;
    }
    if (group) return interaction.reply({ content: 'Unknown ticket panel command.', ephemeral: true });

    if (subcommand !== 'post') return interaction.reply({ content: 'Use /staff panel post for staff applications.', ephemeral: true });

    await interaction.deferReply({ ephemeral: true });

    try {
      await ensureTicketInfrastructure(interaction.guild);

      const menu = new StringSelectMenuBuilder()
        .setCustomId('ticket_select')
        .setPlaceholder('Select an option...')
        .addOptions(
          publicTicketEntries().map(([value, ticket]) => ({
            value,
            label: ticket.label,
            description: ticket.description.slice(0, 100),
            emoji: ticket.emoji,
          })),
        );

      const container = new ContainerBuilder()
        .setAccentColor(0xffc107)
        .addTextDisplayComponents(new TextDisplayBuilder().setContent('# 🎫 Create a New Ticket'))
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(TICKET_PANEL_DESCRIPTION))
        .addSeparatorComponents(new SeparatorBuilder().setDivider(true))
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(TICKET_PANEL_RULES))
        .addSeparatorComponents(new SeparatorBuilder().setDivider(true))
        .addActionRowComponents(new ActionRowBuilder().addComponents(menu));

      await interaction.channel.send({
        flags: MessageFlags.IsComponentsV2,
        components: [container],
      });

      await interaction.editReply('✅ Ticket panel posted. All required ticket categories and private ticket log/transcript channels were checked automatically.');
    } catch (error) {
      await interaction.editReply(`❌ I could not set up the ticket system automatically: ${error.message}`).catch(() => {});
    }
  },
};
