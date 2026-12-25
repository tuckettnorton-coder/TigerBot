import { PermissionFlagsBits } from 'discord.js';

export function isGuildAdmin(guild, userId, member = guild?.members?.cache?.get(userId)) {
  if (!guild || !userId) return false;
  if (guild.ownerId === userId) return true;
  if (member?.id && member.id !== userId) return false;
  return Boolean(member?.permissions?.has?.(PermissionFlagsBits.Administrator));
}

export function hasGuildBypass(context, commandName = context.commandName) {
  // The server command contains the backup and recovery workflow.
  if (!context.guild || commandName === 'server') return false;
  const id = context.user?.id ?? context.author?.id ?? context.member?.id;
  return isGuildAdmin(context.guild, id, context.member) ||
    Boolean(id && context.memberPermissions?.has?.(PermissionFlagsBits.Administrator));
}
