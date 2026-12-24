import { PermissionFlagsBits } from 'discord.js';
import { logger } from '../utils/logger.js';

export const ATTACHMENT_ONLY_CHANNEL_ID = '1585495645014196324';

const EXEMPT_ROLE_IDS = [
  '1513634231480483991', // Staff Team
  '1585461267785846784', // Media Mod
];

function hasMemberData(member) {
  return typeof member?.roles?.cache?.has === 'function' &&
    typeof member?.permissions?.has === 'function';
}

// Returns true when this filter handles a disallowed message, so downstream
// handlers cannot send a warning or process it as a command.
export async function enforceAttachmentOnlyChannel(message) {
  if (message?.channelId !== ATTACHMENT_ONLY_CHANNEL_ID || !message.guild) return false;
  if (message.author?.bot || message.webhookId || message.system) return false;

  if (message.partial) {
    try {
      message = await message.fetch();
    } catch (error) {
      logger.warn('Attachment-only channel: could not fetch partial message.', error);
      return false;
    }
  }

  if (!message.author || message.author.bot || message.webhookId || message.system) return false;
  // A real Discord attachment (of any file type) is enough. Text accompanying
  // an attachment is allowed; links, embeds and stickers alone are not files.
  if (message.attachments?.size !== 0) return false;
  if (message.author.id === message.guild.ownerId) return false;

  let member = message.member;
  if (!hasMemberData(member)) {
    try {
      member = await message.guild.members.fetch(message.author.id);
    } catch (error) {
      logger.warn('Attachment-only channel: could not verify member exemptions; skipping deletion.', error);
      return false;
    }
  }
  // Do not risk deleting an exempt user's message if member data is unavailable.
  if (!hasMemberData(member)) return false;
  if (member.permissions.has(PermissionFlagsBits.Administrator) ||
      EXEMPT_ROLE_IDS.some(roleId => member.roles.cache.has(roleId))) return false;

  try {
    await message.delete();
  } catch (error) {
    logger.warn('Attachment-only channel: could not delete message. Check Manage Messages permission.', error);
  }
  return true;
}
