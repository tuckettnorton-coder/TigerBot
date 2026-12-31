import { startTicketReminder } from './ticketReminders.js';
import { isGuildAdmin } from '../utils/guildAccess.js';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
  OverwriteType,
} from 'discord.js';
import { regularClaimPanel } from './regularGiveawayClaims.js';
import { TICKET_TYPES, BUILDER_TICKET_STAFF_ROLE_ID } from '../config/ticketTypes.js';
import { isSpawnerPriceUpdatePanel } from '../config/spawnerPricePanel.js';
import { buildTicketOpeningEmbed } from '../utils/ticket/openingPanel.js';
import { ticketLifecycleLogger, TICKET_LIFECYCLE_REASON_PREFIX } from './tickets/ticketLifecycleLogger.js';
import { storeTranscript, bindTranscriptMessage, bindTicketOwner, getTicketOwner, saveCloseRequest, getCloseRequest, clearCloseRequest, listCloseRequests } from './transcriptStore.js';
import { createTranscriptToken } from './transcriptArchive.js';
import { parseSponsorAmount, SponsorInputError } from './sponsorService.js';

const LOG_CHANNEL_NAME = '📝│logs';
const TRANSCRIPT_CHANNEL_NAME = '📝│transcripts';
const CLOSE_REQUEST_DURATION_MS = 24 * 60 * 60 * 1000;
const closingCloseRequests = new Set();
const closeRequestLocks = new Map();

// Serialize refresh, confirmation, cancellation, and timeout for each ticket.
export async function withCloseRequestLock(ticketId, action) {
  const key = String(ticketId);
  const previous = closeRequestLocks.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(action);
  closeRequestLocks.set(key, current);
  try {
    return await current;
  } finally {
    if (closeRequestLocks.get(key) === current) closeRequestLocks.delete(key);
  }
}

function roleByName(guild, name) {
  const value = String(name).trim();
  return guild.roles.cache.get(value) || guild.roles.cache.find((role) => role.name.toLowerCase() === value.toLowerCase()) || null;
}

export function resolveRoles(guild, names = []) {
  return [...new Set(names)].map((name) => roleByName(guild, name)).filter(Boolean);
}

function ticketDefinitionFromCategory(categoryName) {
  if (String(categoryName || '').toLowerCase() === 'shulker service') return 'shulker_service';
  return Object.entries(TICKET_TYPES).find(([, ticket]) => ticket.categoryName.toLowerCase() === String(categoryName || '').toLowerCase())?.[0] || null;
}

const UNIVERSAL_TICKET_STAFF_ROLE_ID = '1513634231480483991';

// Notification roles normally also receive ticket access. A ticket can
// explicitly designate a role as ping-only without affecting other services.
export function resolveTicketAccessRoles(guild, ticket) {
  const pingOnly = new Set([UNIVERSAL_TICKET_STAFF_ROLE_ID, BUILDER_TICKET_STAFF_ROLE_ID, ...(ticket.pingOnlyRoles || [])]);
  return [...new Map(resolveRoles(guild, [
    ...(ticket.pingRoles || []),
    ...(ticket.accessRoles || []),
  ]).filter(role => !pingOnly.has(role.id)).map(role => [role.id, role])).values()];
}

export function isStaffForTicket(member, ticket) {
  if (!member || !ticket) return false;
  if (isGuildAdmin(member.guild, member.id, member) || member.permissions?.has(PermissionFlagsBits.Administrator)) return true;
  if (ticket.supportUsers?.includes(member.id)) return true;

  const staffRoles = resolveTicketAccessRoles(member.guild, ticket);
  return staffRoles.some((role) => member.roles.cache.has(role.id));
}

function originalTicketName(channel) {
  return String(channel.topic || '').match(/This is the start of the #(.+?) private channel\./)?.[1] || channel.name;
}

export function getTicketFromChannel(channel) {
  if (!channel || channel.type !== ChannelType.GuildText) return null;
  const categoryName = channel.parent?.name || null;
  // Building and Digging tickets share the same Discord category, so the
  // category alone cannot identify the ticket type. Use the channel prefix
  // first, then fall back to the category for older/other ticket channels.
  const explicitType = String(channel.topic || '').match(/\| Ticket service:\s*([a-z_]+)/)?.[1];
  const originalName = originalTicketName(channel);
  const code = channel.name.match(/-(\d{4})$/)?.[1] || originalName.match(/-(\d{4})$/)?.[1] || null;
  const typeFromChannelName =
    TICKET_TYPES[explicitType] ? explicitType :
    originalName.startsWith('building-') ? 'building_services' :
    originalName.startsWith('digging-') ? 'digging_services' :
    originalName.startsWith('clip-farm-') ? 'clip_farm_request' :
    (originalName.startsWith('regear-') || originalName.startsWith('shulker-')) ? 'shulker_service' :
    null;
  const typeByCategoryId = Object.entries(TICKET_TYPES).find(([, definition]) => definition.categoryId === channel.parentId)?.[0];
  const typeId = typeFromChannelName || typeByCategoryId || ticketDefinitionFromCategory(categoryName);
  const openerOverwrite = channel.permissionOverwrites?.cache.find((overwrite) => {
    if (overwrite.type !== 1) return false;
    if (!overwrite.allow?.has(PermissionFlagsBits.ViewChannel)) return false;
    return channel.guild.members.cache.has(overwrite.id) || /^\d+$/.test(overwrite.id);
  });

  if (!code || !categoryName || !openerOverwrite) return null;

  return { typeId, openerId: openerOverwrite.id, categoryName: TICKET_TYPES[typeId]?.categoryName || categoryName, claimedBy: null, code };
}

// Remove the old grant from open buying/selling tickets on startup. Only
// the configured ping-only role overwrite is touched; participants, other
// role overwrites, category permissions and ticket content are untouched.
export async function reconcileSpawnerTicketPermissions(client) {
  const definition = TICKET_TYPES.buying_selling_spawners;
  const roleId = UNIVERSAL_TICKET_STAFF_ROLE_ID;
  if (!definition.pingOnlyRoles?.includes(roleId)) return { updated: 0, errors: 0 };
  let updated = 0, errors = 0;
  for (const guild of client.guilds.cache.values()) {
    if (!guild.roles.cache.has(roleId)) continue;
    try { await guild.channels.fetch(); }
    catch (error) {
      errors += 1;
      console.warn('Could not fetch tickets to update spawner permissions:', error);
      continue;
    }
    for (const channel of guild.channels.cache.values()) {
      if (channel.type !== ChannelType.GuildText) continue;
      const overwrite = channel.permissionOverwrites?.cache.get(roleId);
      // Keep deny-only overwrites, which grant no access.
      if (!overwrite || overwrite.type !== OverwriteType.Role || overwrite.allow?.bitfield === 0n) continue;
      const explicitlyTagged = /\| Ticket service:\s*buying_selling_spawners(?:\s|$)/.test(channel.topic || '') &&
        /^Ticket owner:\s*\d{17,20}\b/.test(channel.topic || '');
      if (!explicitlyTagged && getTicketFromChannel(channel)?.typeId !== 'buying_selling_spawners') continue;
      try {
        await channel.permissionOverwrites.delete(roleId, 'TigerBot: Staff Team is ping-only for buying/selling spawner tickets');
        updated += 1;
      } catch (error) {
        errors += 1;
        console.warn('Could not remove ping-only role permission from ticket ' + channel.id + ':', error);
      }
    }
  }
  return { updated, errors };
}

function categoryByName(guild, name) {
  return guild.channels.cache.find(
    (channel) => channel.type === ChannelType.GuildCategory && channel.name.toLowerCase() === name.toLowerCase(),
  ) || null;
}

export async function ensureTicketCategories(guild) {
  const names = [...new Set(Object.values(TICKET_TYPES).map((ticket) => ticket.categoryName))];
  const categories = {};
  for (const name of names) {
    const configuredId = Object.values(TICKET_TYPES).find((ticket) => ticket.categoryName === name)?.categoryId;
    if (configuredId) {
      const configured = await guild.channels.fetch(configuredId).catch(() => null);
      if (configured?.type === ChannelType.GuildCategory) categories[name] = configured;
      continue;
    }
    let category = categoryByName(guild, name);
    if (!category) category = await guild.channels.create({ name, type: ChannelType.GuildCategory, reason: 'TigerBot automatic ticket category setup' });
    categories[name] = category;
  }
  return categories;
}

async function findUtilityChannel(guild, name) {
  return guild.channels.cache.find(
    (candidate) => candidate.type === ChannelType.GuildText && candidate.name.toLowerCase() === name.toLowerCase(),
  ) || null;
}

export async function ensureTicketInfrastructure(guild) {
  const categories = await ensureTicketCategories(guild);
  const logChannel = await findUtilityChannel(guild, LOG_CHANNEL_NAME);
  const transcriptChannel = await findUtilityChannel(guild, TRANSCRIPT_CHANNEL_NAME);
  return { categories, logChannel, transcriptChannel };
}

function cleanChannelPart(value, fallback = 'ticket') {
  return String(value || fallback)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || fallback;
}

function ticketName(user, code, ticket, answers = {}) {
  if (ticket?.label === 'Buying/Selling Spawners') {
    const spawnerType = cleanChannelPart(answers.spawner_type || answers['what_type_of_spawner'] || 'spawner');
    const amount = cleanChannelPart(answers.amount || 'amount');
    const buySell = cleanChannelPart(answers.buy_or_sell || answers['buy_sell'] || 'trade');
    return `${spawnerType}-${amount}-${buySell}-${code}`.slice(0, 100);
  }
  if (ticket?.label === 'Claim Giveaway') {
    const host = cleanChannelPart(answers.hosted_by || 'giveaway');
    const amount = cleanChannelPart(answers.win_amount || 'amount');
    return `${host}-${amount}-${code}`.slice(0, 100);
  }
  if (ticket?.label === 'Building services') return `building-${code}`;
  if (ticket?.label === 'Digging services') return `digging-${code}`;
  if (ticket?.label === 'Support') return `support-${code}`;
  if (ticket?.label === 'Bot Support') return `bot-support-${code}`;
  if (ticket?.label === 'Buy a Custom Bot') return `custom-bot-${code}`;
  if (ticket?.label === 'Regear Service') return `regear-${code}`;
  if (ticket?.label === 'Middleman service') return `mm-${code}`;
  if (ticket?.label === 'Clip Farm Request') return `clip-farm-${code}`;
  if (ticket?.label === 'Sponsor a giveaway') {
    const amount = cleanChannelPart(answers.sponsor_amount || 'amount');
    return `sponsor-${amount}-${code}`.slice(0, 100);
  }
  const cleanUser = cleanChannelPart(user.username, 'user').slice(0, 18);
  return `ticket-${cleanUser}-${code}`;
}

export const MAX_OPEN_TICKETS_PER_TYPE = 3;
const SPAWNER_SERVICE = 'buying_selling_spawners';
export function ticketLimit(typeId) {
  return typeId === SPAWNER_SERVICE ? 7 : MAX_OPEN_TICKETS_PER_TYPE;
}

const ticketCreationLocks = new Map();

// Count by service, not category: building and digging share a category.
// The original owner must be counted, not a staff member added to the ticket.
export async function findOpenTicketsOfType(guild, userId, typeId) {
  if (!Object.hasOwn(TICKET_TYPES, typeId)) throw new Error('Unknown ticket type.');
  const channels = await guild.channels.fetch();
  const open = [];
  for (const channel of (channels || guild.channels.cache).values()) {
    if (channel?.type !== ChannelType.GuildText) continue;
    const topic = String(channel.topic || '');
    const taggedType = topic.match(/\| Ticket service:\s*([a-z_]+)(?:\s|$)/)?.[1];
    const taggedOwner = topic.match(/^Ticket owner:\s*(\d{17,20})\b/)?.[1];
    const parsed = taggedType && taggedOwner ? null : getTicketFromChannel(channel);
    const actualType = taggedType || parsed?.typeId;
    if (actualType !== typeId) continue;
    const ownerId = taggedOwner || await getTicketOwner(channel.id) || parsed?.openerId;
    if (ownerId === userId) open.push(channel);
  }
  return open;
}

export function formatTicketLimitMessage(typeId, openTickets) {
  const limit = ticketLimit(typeId);
  const links = openTickets.slice(0, limit).map(channel => `<#${channel.id}>`).join(', ');
  const rule = typeId === SPAWNER_SERVICE
    ? `You can have **${limit} open spawner tickets**, one per spawner type.`
    : `You can have up to **${limit} open tickets** of type **${TICKET_TYPES[typeId].label}**.`;
  return `❌ ${rule} Close an open ticket before creating another.\nOpen tickets: ${links}`;
}

function buildWelcomeText(guild, template, user, fallback) {
  let text = String(template || fallback).replaceAll('{user}', `<@${user.id}>`);
  const guildRoles = [...guild.roles.cache.values()].sort((a, b) => b.name.length - a.name.length);
  for (const role of guildRoles) text = text.replaceAll(`@${role.name}`, `<@&${role.id}>`);
  return text;
}

// Recheck the limit inside a per-user/service lock so concurrent submissions
// cannot all pass the limit check before their channels have been created.
export async function createTicketChannel(options) {
  const { guild, user, typeId } = options;
  const submittedAt = options.submittedAt ?? Date.now();
  const key = `${guild.id}:${user.id}:${typeId}`;
  const previous = ticketCreationLocks.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(() => createTicketChannelUnlocked({ ...options, submittedAt }));
  ticketCreationLocks.set(key, current);
  try {
    return await current;
  } finally {
    if (ticketCreationLocks.get(key) === current) ticketCreationLocks.delete(key);
  }
}

async function createTicketChannelUnlocked({ guild, user, typeId, answers = {}, panelFields = [], autoClaim = false, submittedAt }) {
  const ticket = TICKET_TYPES[typeId];
  if (!ticket) throw new Error('Unknown ticket type.');
  if (typeId === 'clip_farm_request') {
    // Preserve both answers in the opening embed; reject empty or oversized input.
    for (const field of ticket.form) {
      const value = String(answers[field.id] ?? '').trim();
      if (!value || value.length > field.maxLength) {
        throw new Error(`Please answer "${field.label}" (1–${field.maxLength} characters).`);
      }
    }
  }
  const bypass = isGuildAdmin(guild, user.id);
  if (!bypass && typeId === 'sponsor_giveaway') {
    const minimum = 25_000_000n;
    const message = 'Sponsor giveaways require a valid amount of at least **25M (25,000,000)**. Please enter 25M or more.';
    let amount;
    try {
      amount = parseSponsorAmount(String(answers.sponsor_amount ?? '').trim().replace(/^\$\s*/, ''));
    } catch (error) {
      if (!(error instanceof SponsorInputError)) throw error;
      throw new Error(message);
    }
    if (amount < minimum) throw new Error(message);
  }
  const openTickets = bypass ? [] : await findOpenTicketsOfType(guild, user.id, typeId);
  if (typeId === SPAWNER_SERVICE) {
    // The topic keeps the original mob-quantity-trade-code name after staff renames.
    const mob = cleanChannelPart(answers.spawner_type || answers.what_type_of_spawner, '');
    if (!mob) throw new Error('Please select a spawner type.');
    const existing = openTickets.find(channel => originalTicketName(channel)?.startsWith(`${mob}-`));
    if (existing) {
      return { existing, limitMessage: `❌ You already have a ticket for this spawner type: <#${existing.id}>. Buying and selling share the same limit. Close it first or choose another type.` };
    }
  }
  if (openTickets.length >= ticketLimit(typeId)) {
    return { existing: openTickets[0], limitMessage: formatTicketLimitMessage(typeId, openTickets) };
  }
  const category = ticket.categoryId
    ? await guild.channels.fetch(ticket.categoryId).catch(() => null)
    : (categoryByName(guild, ticket.categoryName) || (await ensureTicketCategories(guild))[ticket.categoryName]);
  if (!category || category.type !== ChannelType.GuildCategory) {
    throw new Error(`Could not find ticket category \"${ticket.categoryName}\" (${ticket.categoryId || 'not configured'}).`);
  }

  const pingRoles = resolveRoles(guild, ticket.pingRoles);
  const supportRoles = resolveTicketAccessRoles(guild, ticket);
  const supportUsers = [...new Set(ticket.supportUsers || [])].filter((id) => id !== user.id);

  let code; let name;
  do {
    code = String(Math.floor(1000 + Math.random() * 9000));
    name = ticketName(user, code, ticket, answers);
  } while (guild.channels.cache.some((channel) => channel.name === name));

  const overwrites = [
    { id: guild.roles.everyone.id, type: OverwriteType.Role, deny: [PermissionFlagsBits.ViewChannel] },
    { id: user.id, type: OverwriteType.Member, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks] },
    ...supportUsers.map((id) => ({ id, type: OverwriteType.Member, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.UseApplicationCommands] })),
    ...supportRoles.map((role) => ({
      id: role.id,
      type: OverwriteType.Role,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.UseApplicationCommands],
    })),
  ];
  if (guild.members.me) overwrites.push({
    id: guild.members.me.id,
    type: OverwriteType.Member,
    allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.UseApplicationCommands],
  });

  const channel = await guild.channels.create({
    name,
    type: ChannelType.GuildText,
    parent: category.id,
    topic: `Ticket owner: ${user.id} | This is the start of the #${name} private channel. | Ticket service: ${typeId}`,
    permissionOverwrites: overwrites,
    reason: `TigerBot ticket opened by ${user.tag} (${ticket.label})`,
  });

  // Retain the purpose, without copying the entire form, attachments or coordinates.
  const purpose = {
    support: answers.support_topic,
    bot_support: answers.issue,
    custom_bot: answers.features,
    building_services: answers.what_built,
    digging_services: answers.area_size,
    buying_selling_spawners: [answers.buy_or_sell, answers.amount, answers.spawner_type].filter(Boolean).join(' '),
    sponsor_giveaway: answers.sponsor_amount,
    claim_giveaway: [answers.win_amount, answers.hosted_by].filter(Boolean).join(' · '),
    clip_farm_request: answers.idea,
    report_staff: answers.what_happened,
    shulker_service: answers.total_shulkers && `${answers.total_shulkers} regear boxes`,
  }[typeId];
  await ticketLifecycleLogger.created(channel, {
    ownerId: user.id, typeId, service: ticket.label, section: ticket.categoryName, code,
    openingReason: String(purpose || ticket.label).trim().slice(0, 4000),
  });

  const mentions = pingRoles.map((role) => `<@&${role.id}>`).join(' ');
  const displayName = user.displayName || user.username;
  let welcomeText = buildWelcomeText(guild, ticket.welcomeMessage, user, `${displayName} Welcome! ${mentions || 'Staff'} will get to you shortly.`);
  // Always include the ticket creator's mention and explicitly allow that user mention.
  // This prevents Discord's allowed-mentions settings from silently suppressing the creator ping.
  if (!welcomeText.includes(`<@${user.id}>`)) welcomeText = `<@${user.id}> ${welcomeText}`;
  const ticketEmbed = buildTicketOpeningEmbed({ ticket, typeId, code, answers, panelFields });
  const ticketActionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ticket_close').setLabel('Close Ticket').setStyle(ButtonStyle.Danger),
    ...(typeId === 'shulker_service' ? [] : [new ButtonBuilder().setCustomId('calculate_ticket').setLabel('Calculate').setEmoji('🧮').setStyle(ButtonStyle.Primary)]),
    new ButtonBuilder().setCustomId('ticket_add_user').setLabel('Add User').setEmoji('👤').setStyle(ButtonStyle.Secondary),
  );
  const welcomeRoleIds = [...welcomeText.matchAll(/<@&(\d+)>/g)].map((match) => match[1]);
  const allowedRoleIds = [...new Set([...pingRoles.map((role) => role.id), ...welcomeRoleIds])];
  await channel.send({
    content: welcomeText,
    allowedMentions: { users: [user.id, ...supportUsers], roles: allowedRoleIds },
  });
  await startTicketReminder(channel, user.id, welcomeText, supportUsers)
    .catch(error => console.warn('Could not persist ticket reminder', channel.id, error));
  const opening = await channel.send({ embeds: [ticketEmbed], components: [ticketActionRow] });
  if (typeId === 'claim_giveaway' && !autoClaim) {
    const verification = await regularClaimPanel(guild, user.id, channel.id, answers.ign, submittedAt);
    // Keep the original ticket and its controls available even if verification fails.
    try {
      await opening.edit({ embeds: [ticketEmbed, verification], allowedMentions: { parse: [] } });
    } catch (error) {
      console.warn('Could not attach giveaway verification to ticket ' + channel.id, error);
      await channel.send({ embeds: [verification], allowedMentions: { parse: [] } });
    }
  }
  // Persist the original creator separately from Discord permission overwrites.
  // Added staff/members can have ViewChannel permission too, so overwrites are
  // not a reliable source of the ticket owner after the ticket has been open.
  await bindTicketOwner(channel.id, user.id);

  return { channel, metadata: { typeId, openerId: user.id, categoryName: ticket.categoryName, code } };
}

export async function requestClose(channel, member) {
  const ticket = getTicketFromChannel(channel);
  if (!ticket) throw new Error('This channel is not a managed ticket.');
  const definition = ticket.typeId ? TICKET_TYPES[ticket.typeId] : null;
  const staffDefinition = definition || { pingRoles: [], accessRoles: [] };
  if (!isStaffForTicket(member, staffDefinition)) throw new Error('Only the ticket staff team can request a close.');

  const posted = await replaceCloseRequest(channel, ticket, ({ ownerMention, expiresAtUnix, closeRequestedAt }) => {
    const staffName = member.displayName || member.user?.displayName || member.user?.username || member.user?.tag || 'Staff Member';
    const embed = new EmbedBuilder()
      .setTitle('Close Request')
      .setDescription(`Staff member **${staffName}** has requested to close this ticket.\n${ownerMention}\n**Confirmation**\n> Would you like to close this ticket?`)
      .addFields({ name: 'Time Remaining', value: `<t:${expiresAtUnix}:R>`, inline: false })
      .setFooter({ text: `Powered by TicketCord.com • <t:${closeRequestedAt}:f>` });
    return [embed];
  });
  if (posted) await channel.guild.client?.teamStats?.record(channel.guild, member.id, 'request', channel.id,
    { typeId: ticket.typeId, ownerId: String(channel.topic || '').match(/^Ticket owner:\s*(\d+)/)?.[1] || ticket.openerId }, member);
  return posted;
}

// Internal price-update path only: use the same saved timer and buttons as
// /closerequest, without posting the usual additional staff-request embed.
// Returns null if a manual (or unidentifiable legacy) close request is pending.
export async function requestSpawnerPriceClose(channel, priceEmbed) {
  const ticket = getTicketFromChannel(channel);
  if (ticket?.typeId !== 'buying_selling_spawners' ||
      !isSpawnerPriceUpdatePanel({ embeds: [priceEmbed] })) {
    throw new Error('This is not a managed spawner price update.');
  }
  return replaceCloseRequest(channel, ticket, () => [priceEmbed], { replacePriceQuote: true });
}

async function replaceCloseRequest(channel, ticket, buildEmbeds, { replacePriceQuote = false } = {}) {
  return withCloseRequestLock(channel.id, async () => {
    const active = await getCloseRequest(channel.id);
    // A staff close request normally means the deal is finished. Do this
    // inside the shared lock so a concurrent /closerequest cannot be replaced.
    if (replacePriceQuote && active?.source === 'manual') return null;

    const oldPanels = await findCloseRequestPanels(channel, active, replacePriceQuote);
    if (replacePriceQuote) {
      const currentPanels = oldPanels.filter(panel => isCloseRequestPanel(panel, channel.client.user.id));
      // Recognize existing manual requests from older bot versions too, even
      // if storage does not have the new source marker.
      if (currentPanels.some(panel => !isSpawnerPriceUpdatePanel(panel))) return null;
      // If a legacy timer exists, only replace it when its active price-update
      // panel can be identified. Unknown/deleted panels are left to close normally.
      if (active && active.source !== 'spawner_price_update' &&
          !currentPanels.some(panel => (!active.messageId || panel.id === active.messageId) && isSpawnerPriceUpdatePanel(panel))) {
        return null;
      }
    }

    // Use the persisted original owner, not an added participant's overwrite.
    let ownerId = await getTicketOwner(channel.id);
    if (!ownerId) {
      const topicOwnerMatch = String(channel.topic || '').match(/Ticket owner:\s*(\d{17,20})\b/);
      if (topicOwnerMatch) ownerId = topicOwnerMatch[1];
    }
    if (!ownerId && replacePriceQuote) throw new Error('Original ticket owner not found');
    if (!ownerId) ownerId = ticket.openerId;

    // Replacing a price quote can remove multiple historical panels. Clear
    // the old deadline first so a partial deletion or failed post cannot
    // leave an invisible timer that closes the ticket.
    if (active && replacePriceQuote) await clearCloseRequest(channel.id);
    for (const oldPanel of oldPanels) {
      try {
        // Manual /closerequest still preserves a current quote. Only a NEW
        // price update deletes previous price quotes, including cancelled ones.
        if (isSpawnerPriceUpdatePanel(oldPanel) && !replacePriceQuote) {
          await oldPanel.edit({ components: [], allowedMentions: { parse: [] } });
        } else await oldPanel.delete();
      } catch (error) {
        if (Number(error?.code) !== 10008) throw error;
      }
    }

    // Cancel the previous timer before sending its replacement. If posting
    // fails, a removed request must not silently close the ticket later.
    if (active && !replacePriceQuote) await clearCloseRequest(channel.id);

    const ownerMention = `<@${ownerId}>`;
    const closeRequestedAt = Math.floor(Date.now() / 1000);
    const expiresAt = Date.now() + CLOSE_REQUEST_DURATION_MS;
    const expiresAtUnix = Math.floor(expiresAt / 1000);
    const embeds = buildEmbeds({ ownerMention, expiresAtUnix, closeRequestedAt });
    const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('ticket_close_confirm').setLabel('Confirm').setStyle(ButtonStyle.Danger), new ButtonBuilder().setCustomId('ticket_close_cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary));
    const message = await channel.send({ content: ownerMention, embeds, components: [row], allowedMentions: { parse: [], users: [ownerId] } });
    await saveCloseRequest(channel.id, expiresAt, message.id, replacePriceQuote ? 'spawner_price_update' : 'manual');
    return message;
  });
}

function isCloseRequestPanel(message, botId) {
  return message.author?.id === botId &&
    (message.embeds?.some((embed) => embed.title === 'Close Request') || isSpawnerPriceUpdatePanel(message)) &&
    message.components?.some((row) => row.components?.some((button) => button.customId === 'ticket_close_confirm'));
}

async function findCloseRequestPanels(channel, active, includePreviousPriceQuotes = false) {
  const botId = channel.client.user.id;
  if (active?.messageId && !includePreviousPriceQuotes) {
    try {
      const panel = await channel.messages.fetch({ message: active.messageId, force: true });
      if (isCloseRequestPanel(panel, botId)) return [panel];
    } catch (error) {
      if (Number(error?.code) !== 10008) throw error;
    }
  }

  // Find legacy requests and, on price changes, all older price quotes (even
  // ones with cancelled buttons) regardless of how busy the ticket is.
  const panels = [];
  let before;
  while (true) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (!batch.size) break;
    for (const message of batch.values()) {
      if (isCloseRequestPanel(message, botId) ||
          (includePreviousPriceQuotes && message.author?.id === botId && isSpawnerPriceUpdatePanel(message))) {
        panels.push(message);
      }
    }
    if (batch.size < 100) break;
    before = batch.last().id;
  }
  return panels;
}

async function fetchAllMessages(channel) {
  const all = []; let before;
  while (true) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (!batch.size) break;
    all.push(...batch.values()); before = batch.last().id;
    if (batch.size < 100) break;
  }
  return all.reverse();
}

function escapeHtml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function buildTranscriptHtml(channel, actor, messages) {
  const actorName = actor?.displayName || actor?.user?.displayName || actor?.user?.username || 'Unknown';
  const body = messages.map((message) => {
    const attachments = [...message.attachments.values()].map((attachment) => `<p>📎 <a href=\"${escapeHtml(attachment.url)}\">${escapeHtml(attachment.name || attachment.url)}</a></p>`).join('');
    const embeds = message.embeds?.length ? `<p><i>[${message.embeds.length} embed(s)]</i></p>` : '';
    return `<article><b>${escapeHtml(message.author.displayName || message.author.username)}</b> <small>${escapeHtml(message.createdAt.toISOString())}</small><pre>${escapeHtml(message.content || '')}</pre>${attachments}${embeds}</article>`;
  }).join('');
  return `<!doctype html><html><head><meta charset=\"utf-8\"><title>${escapeHtml(channel.name)}</title><style>body{font-family:Arial,sans-serif;background:#111;color:#eee;padding:24px;max-width:1100px;margin:auto}article{padding:12px 0;border-bottom:1px solid #333}small{color:#aaa}pre{white-space:pre-wrap;font:inherit;margin:6px 0}a{color:#7dd3fc}</style></head><body><h1>${escapeHtml(channel.name)}</h1><p>Closed by ${escapeHtml(actorName)} • ${escapeHtml(new Date().toISOString())}</p>${body}</body></html>`;
}

export async function closeTicketsForUser(guild, userId) {
  if (!guild || !userId) return 0;

  try { await guild.channels.fetch(); } catch {}

  const tickets = [];
  for (const channel of guild.channels.cache.values()) {
    if (channel.type !== ChannelType.GuildText) continue;

    // The original owner is stored separately from permission overwrites.
    // This is important because staff/added users can also have ViewChannel
    // permission and must never be treated as the ticket owner.
    let ownerId = await getTicketOwner(channel.id);
    if (!ownerId) {
      const topicOwnerMatch = String(channel.topic || '').match(/Ticket owner:\s*(\d{17,20})\b/);
      ownerId = topicOwnerMatch?.[1] || null;
    }

    // Legacy tickets that predate the persistent owner record can still be
    // handled by the existing permission-overwrite fallback.
    if (!ownerId) {
      ownerId = getTicketFromChannel(channel)?.openerId || null;
    }

    if (ownerId === String(userId)) tickets.push(channel);
  }

  let closed = 0;
  for (const channel of tickets) {
    try {
      // Use the bot user as the actor because the owner has left the server.
      await closeTicket(channel, guild.client.user, 'Ticket owner left the server');
      closed += 1;
    } catch (error) {
      console.warn(`Could not auto-close ticket ${channel.id} after owner ${userId} left: ${error.message}`);
    }
  }

  return closed;
}

export async function closeTicket(channel, actor, reason = 'Ticket close confirmed') {
  const ticket = getTicketFromChannel(channel);
  if (!ticket) throw new Error('This channel is not a managed ticket.');
  const transcriptChannel = await findUtilityChannel(channel.guild, TRANSCRIPT_CHANNEL_NAME);
  if (!transcriptChannel) throw new Error(`The #${TRANSCRIPT_CHANNEL_NAME} channel was not found. Please create it first.`);

  const messages = await fetchAllMessages(channel);
  const html = buildTranscriptHtml(channel, actor, messages);
  const transcriptBuffer = Buffer.from(html, 'utf8');
  const transcriptFileName = `${channel.name}-transcript.html`;
  const actorName = actor?.displayName || actor?.user?.displayName || actor?.user?.username || 'Unknown';
  const ticketNumber = channel.name.match(/-(\d{4})$/)?.[1] || channel.id.slice(-4);
  const durationMinutes = Math.max(0, Math.floor((Date.now() - channel.createdTimestamp) / 60000));
  // Use the persistent owner first so transcripts and DMs still target the
  // original creator even if staff or other members were added to the ticket.
  const creatorId = (await getTicketOwner(channel.id))
    || String(channel.topic || '').match(/Ticket owner:\s*(\d{17,20})\b/)?.[1]
    || ticket.openerId;
  const subject = TICKET_TYPES[ticket.typeId]?.label || ticket.categoryName || 'Support Ticket';
  const lifecycle = await ticketLifecycleLogger.capture(channel, { ownerId: creatorId });

  // Keep every previous transcript message in the transcripts channel.
  // Each closed ticket gets its own persistent transcript entry, so closing
  // a new ticket never deletes or replaces transcripts from older tickets.

  // Store the transcript behind a button instead of uploading it into the
  // transcripts channel. This keeps the channel message identical to the DM.
  const closedAtMs = Date.now();
  const transcriptToken = createTranscriptToken(channel.id, closedAtMs);
  await storeTranscript(transcriptToken, transcriptBuffer, transcriptFileName, {
    guildId: channel.guild.id,
    ownerId: creatorId,
    transcriptChannelId: transcriptChannel.id,
  }, closedAtMs);

  const closedAt = Math.floor(closedAtMs / 1000);
  // Keep the original transcript panel exactly as it was, with the full
  // ticket ID added as one extra field.
  const transcriptEmbed = new EmbedBuilder()
    .setTitle('Auto-Generated Transcript')
    .setDescription(`Transcript automatically generated for ticket #${ticketNumber}. Downloads expire after 90 days.`)
    .addFields(
      {
        name: 'Ticket',
        value: [
          `> Ticket #${ticketNumber}`,
          `> Created by <@${creatorId}>`,
          `> ${messages.length} message${messages.length === 1 ? '' : 's'}`,
        ].join('\\n'),
      },
      {
        name: 'Generation',
        value: [
          `> Duration: ${durationMinutes} minute${durationMinutes === 1 ? '' : 's'}`,
          '> Status: Closed (Auto-transcript)',
        ].join('\\n'),
      },
      {
        name: 'Subject',
        value: `> ${subject.slice(0, 1024)}`,
      },
      {
        name: 'ID',
        value: `> ${channel.id}`,
      },
    )
    .setFooter({ text: `Powered by TicketCord.com • <t:${closedAt}:f>` });
  const downloadRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
       .setCustomId(`download_transcript:${transcriptToken}`)
      .setLabel('Download Transcript')
      .setEmoji('📄')
      .setStyle(ButtonStyle.Secondary),
  );

  // Send exactly one message: the same clean panel and download button used in DMs.
  const transcriptPanelMessage = await transcriptChannel.send({
    embeds: [transcriptEmbed],
    components: [downloadRow],
  });
  await bindTranscriptMessage(transcriptPanelMessage.id, transcriptToken);

  try {
    // Fetch the user directly so this still works when the ticket owner has
    // already left the server and is no longer a GuildMember.
    const owner = await channel.client.users.fetch(creatorId);
    // DM panel uses the exact compact closed-ticket format requested.
    const dmMessage = await owner.send({
      embeds: [transcriptEmbed],
      components: [downloadRow],
    });
    await bindTranscriptMessage(dmMessage.id, transcriptToken);

  } catch (dmError) {
    // Do not let a failed DM prevent the ticket from being closed.
    console.warn(`Could not DM transcript to ticket creator ${creatorId}: ${dmError.message}`);
  }
  await channel.delete(`${TICKET_LIFECYCLE_REASON_PREFIX} Ticket closed by ${actorName}`);
  await ticketLifecycleLogger.closed(channel, lifecycle, actor?.id || actor?.user?.id, reason);
  // Only discard the timer after a successful close; failed closes are retried.
  await clearCloseRequest(channel.id);
}


// Kept for compatibility with existing interaction handlers. Ticket logging is intentionally disabled.
export async function logTicket(_guild, _message) {
  return null;
}


export async function processCloseRequestTimers(client) {
  const requests = await listCloseRequests();
  const now = Date.now();
  for (const request of requests) {
    if (request.expiresAt > now || closingCloseRequests.has(request.ticketId)) continue;
    closingCloseRequests.add(request.ticketId);
    try {
      await withCloseRequestLock(request.ticketId, async () => {
        // A repeat request may have refreshed the deadline after this list
        // of expired timers was loaded.
        const current = await getCloseRequest(request.ticketId);
        if (!current || current.expiresAt > Date.now()) return;
        let channel;
        try {
          // A ticket channel might not be present in the cache after a restart.
          channel = await client.channels.fetch(request.ticketId);
        } catch (error) {
          if (Number(error?.code) === 10003) {
            // Discord confirms that the channel was already deleted.
            await clearCloseRequest(request.ticketId);
            return;
          }
          // Keep the timer if Discord is temporarily unavailable.
          throw error;
        }
        if (!channel || channel.type !== ChannelType.GuildText) {
          await clearCloseRequest(request.ticketId);
          return;
        }
        if (!getTicketFromChannel(channel)) {
          await clearCloseRequest(request.ticketId);
          return;
        }
        // closeTicket clears the timer only after the channel was deleted.
        await closeTicket(channel, client.user, '24-hour close request expired');
      });
    } catch (error) {
      console.warn(`Could not auto-close ticket ${request.ticketId}: ${error.message}`);
    } finally {
      closingCloseRequests.delete(request.ticketId);
    }
  }
}

