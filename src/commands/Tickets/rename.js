import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { getTicketFromChannel, isStaffForTicket } from '../../services/ticketService.js';
import { BUILDER_TICKET_STAFF_ROLE_ID, TICKET_TYPES } from '../../config/ticketTypes.js';
import { ticketLifecycleLogger, TICKET_LIFECYCLE_REASON_PREFIX } from '../../services/tickets/ticketLifecycleLogger.js';

export function canRenameTicket(member, channel, ticket) {
  if (!member || !ticket) return false;
  const isAdmin = member.permissions?.has(PermissionFlagsBits.Administrator);
  const canManageChannels = channel.permissionsFor(member)?.has(PermissionFlagsBits.ManageChannels);
  const definition = TICKET_TYPES[ticket.typeId];
  if (ticket.typeId === 'clip_farm_request' || definition?.pingOnlyRoles?.includes('1513634231480483991')) {
    return Boolean(isAdmin || canManageChannels || isStaffForTicket(member, definition));
  }
  const isStaffRole = member.roles?.cache?.has('1513634231480483991');
  const isBuilderStaff = ['building_services', 'digging_services'].includes(ticket.typeId) &&
    member.roles?.cache?.has(BUILDER_TICKET_STAFF_ROLE_ID);
  return Boolean(isAdmin || isStaffRole || isBuilderStaff || canManageChannels);
}

export default {
  data: new SlashCommandBuilder()
    .setName('rename')
    .setDescription('Rename the current ticket')
    .addStringOption((option) =>
      option
        .setName('name')
        .setDescription('The new ticket name')
        .setRequired(true)
        .setMaxLength(90),
    )
    .setDMPermission(false),

  async execute(interaction) {
    try {
      const ticket = getTicketFromChannel(interaction.channel);
      if (!ticket) {
        return interaction.reply({ content: '❌ This channel is not a managed ticket.', ephemeral: true });
      }

      if (!canRenameTicket(interaction.member, interaction.channel, ticket)) {
        return interaction.reply({ content: '❌ Only the authorized ticket staff or members with Manage Channels can rename this ticket.', ephemeral: true });
      }

      const rawName = interaction.options.getString('name', true).trim();
      const cleanBaseName = rawName
        .toLowerCase()
        .replace(/[^a-z0-9-_ ]/g, '')
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '');

      if (!cleanBaseName) {
        return interaction.reply({ content: '❌ Please provide a valid ticket name.', ephemeral: true });
      }

      const code = String(ticket.code || '').trim();
      const suffix = code ? `-${code}` : '';
      const maxBaseLength = Math.max(1, 90 - suffix.length);
      const cleanName = `${cleanBaseName.slice(0, maxBaseLength)}${suffix}`;

      await interaction.deferReply({ ephemeral: true });
      const oldName = interaction.channel.name;
      const lifecycle = await ticketLifecycleLogger.capture(interaction.channel);
      const renamed = await interaction.channel.setName(cleanName, `${TICKET_LIFECYCLE_REASON_PREFIX} Ticket renamed by ${interaction.user.tag}`);
      await ticketLifecycleLogger.renamed(interaction.channel, lifecycle, interaction.user.id, oldName, renamed.name, 'TigerBot /rename');
      await interaction.editReply(`✅ Ticket renamed to **#${cleanName}**. The ticket code **${code || 'was preserved from the channel'}** was kept automatically.`);
    } catch (error) {
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply(`❌ ${error.message || 'Unable to rename this ticket.'}`).catch(() => {});
      } else {
        await interaction.reply({ content: `❌ ${error.message || 'Unable to rename this ticket.'}`, ephemeral: true }).catch(() => {});
      }
    }
  },
};

