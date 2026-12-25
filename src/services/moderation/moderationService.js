import { isGuildAdmin } from '../../utils/guildAccess.js';
// moderationService.js

import { PermissionFlagsBits } from 'discord.js';
import { logger } from '../../utils/logger.js';
import { TitanBotError, ErrorTypes } from '../../utils/errorHandler.js';
import { logModerationAction } from '../../utils/moderation.js';
import { moderatorAuditReason } from './moderationAuditLogger.js';
import { storeModerationProof, ModerationProofError } from './moderationProof.js';
import { sendPunishmentNotice, withRemovalNotice } from '../../utils/punishmentNotice.js';
import { getFromDb, setInDb } from '../../utils/database.js';

import { memberHasModerationCommandAccess } from '../../utils/permissionGuard.js';
import { hasModerationStaffRole, canUsePunishmentCommand } from '../../utils/punishmentAccess.js';
const MODERATION_LOG_CHANNEL_ID = '1555449614558044230';
const WEEKLY_MODERATION_LIMIT = 3;

function getWeekStart() {
  const date = new Date();
  const day = date.getUTCDay();
  const daysSinceMonday = (day + 6) % 7;
  date.setUTCDate(date.getUTCDate() - daysSinceMonday);
  date.setUTCHours(0, 0, 0, 0);
  return date.toISOString();
}

function getTargetLabel(target) {
  return target.user?.tag ?? target.displayName ?? 'this user';
}

function getHighestRole(member) {
  return member?.roles?.highest ?? null;
}

async function prepareProof(guild, action, targetId, moderatorId, attachment) {
  try {
    return await storeModerationProof(guild, { action, targetId, moderatorId }, attachment);
  } catch (error) {
    if (error instanceof ModerationProofError) {
      throw new TitanBotError(error.message, ErrorTypes.USER_INPUT, error.message);
    }
    throw error;
  }
}

export class ModerationService {

  static async assertModerationCommandAccess(member) {
    const privileged = isGuildAdmin(member?.guild, member?.id, member);
    const hasAllowedRole = hasModerationStaffRole(member);

    if (!privileged && !hasAllowedRole) {
      throw new TitanBotError(
        'Moderation command permission denied',
        ErrorTypes.PERMISSION,
        'You do not have permission to use this moderation command.'
      );
    }
  }

  // These commands keep their Discord command ACLs and also recognize
  // currently authorized Tiger Market staff who lack native permissions.
  static assertDelegatedPunishmentCommandAccess(interaction, config, permission) {
    if (canUsePunishmentCommand(interaction, memberHasModerationCommandAccess(interaction.member, config, permission))) return;
    throw new TitanBotError(
      'Moderation command permission denied',
      ErrorTypes.PERMISSION,
      'You do not have permission to use this moderation command.'
    );
  }

  static async assertWeeklyLimit(guildId, moderatorId, action) {
    if (!['ban', 'kick'].includes(action)) return;

    const key = `moderation_weekly_limit_${guildId}_${moderatorId}_${action}`;
    const weekStart = getWeekStart();
    const current = await getFromDb(key, { weekStart, count: 0 });
    const usage = current?.weekStart === weekStart ? current : { weekStart, count: 0 };

    if (usage.count >= WEEKLY_MODERATION_LIMIT) {
      throw new TitanBotError(
        'Weekly moderation limit reached',
        ErrorTypes.PERMISSION,
        `You have reached your weekly limit of **${WEEKLY_MODERATION_LIMIT} ${action}s**. Your limit resets at the start of next week.`
      );
    }
  }

  static async recordWeeklyAction(guildId, moderatorId, action, requestId = null) {
    if (!['ban', 'kick'].includes(action)) return;

    const key = `moderation_weekly_limit_${guildId}_${moderatorId}_${action}`;
    const weekStart = getWeekStart();
    const current = await getFromDb(key, { weekStart, count: 0 });
    const usage = current?.weekStart === weekStart ? current : { weekStart, count: 0 };
    if (requestId && usage.requestIds?.includes(requestId)) return;
    usage.count += 1;
    if (requestId) usage.requestIds = [...(usage.requestIds || []), requestId];
    if (await setInDb(key, usage) === false && requestId) throw new Error('Ban request weekly moderation count could not be recorded.');
  }

  static buildHierarchyMessage({ actor, actorRole, targetRole, targetLabel, action }) {
    if (actor === 'moderator') {
      return (
        `You cannot ${action} **${targetLabel}** — their role **${targetRole.name}** is equal to or above yours (**${actorRole.name}**). ` +
        `In **Server Settings → Roles**, drag your moderator role above **${targetRole.name}**.`
      );
    }

    return (
      `I cannot ${action} **${targetLabel}** — my role **${actorRole.name}** is equal to or below theirs (**${targetRole.name}**). ` +
      `In **Server Settings → Roles**, drag my bot role above **${targetRole.name}**.`
    );
  }

  static buildHierarchySkipReason(moderator, target, action, actor = 'moderator') {
    const targetLabel = getTargetLabel(target);
    const targetRole = getHighestRole(target);

    if (actor === 'bot') {
      const botMember = target.guild?.members?.me;
      const botRole = getHighestRole(botMember);
      if (!botRole || !targetRole) {
        return `Bot role hierarchy blocked ${action} for ${targetLabel}`;
      }
      return `Bot role **${botRole.name}** is too low for **${targetRole.name}** — move the bot role higher`;
    }

    const modRole = getHighestRole(moderator);
    if (!modRole || !targetRole) {
      return `Role hierarchy blocked ${action} for ${targetLabel}`;
    }
    return `Your role **${modRole.name}** is too low for **${targetRole.name}** — move your role higher`;
  }

  static validateHierarchy(moderator, target, action) {
    if (!moderator || !target) {
      return { valid: false, error: 'Invalid moderator or target' };
    }

    if (isGuildAdmin(moderator.guild, moderator.id, moderator) && target.id !== moderator.guild.ownerId) {
      return { valid: true };
    }

    const modRole = getHighestRole(moderator);
    const targetRole = getHighestRole(target);

    if (!modRole || !targetRole) {
      return {
        valid: false,
        error: 'Could not resolve role hierarchy. Try mentioning the user or use the slash command.',
      };
    }

    if (modRole.position <= targetRole.position) {
      return {
        valid: false,
        error: this.buildHierarchyMessage({
          actor: 'moderator',
          actorRole: modRole,
          targetRole,
          targetLabel: getTargetLabel(target),
          action,
        }),
      };
    }

    return { valid: true };
  }

  static validateBotHierarchy(target, action) {
    if (!target) {
      return { valid: false, error: 'Invalid target' };
    }

    const botMember = target.guild?.members?.me;
    if (!botMember) {
      return { valid: false, error: 'Bot is not in the guild' };
    }

    const botRole = getHighestRole(botMember);
    const targetRole = getHighestRole(target);

    if (!botRole || !targetRole) {
      return {
        valid: false,
        error: 'Could not resolve bot role hierarchy. Check that my role is configured in this server.',
      };
    }

    if (botRole.position <= targetRole.position) {
      return {
        valid: false,
        error: this.buildHierarchyMessage({
          actor: 'bot',
          actorRole: botRole,
          targetRole,
          targetLabel: getTargetLabel(target),
          action,
        }),
      };
    }

    return { valid: true };
  }

  static assertModerationHierarchy(moderator, target, action) {
    const botCheck = this.validateBotHierarchy(target, action);
    if (!botCheck.valid) {
      throw new TitanBotError(botCheck.error, ErrorTypes.PERMISSION, botCheck.error);
    }

    const modCheck = this.validateHierarchy(moderator, target, action);
    if (!modCheck.valid) {
      throw new TitanBotError(modCheck.error, ErrorTypes.PERMISSION, modCheck.error);
    }
  }

  static async banUser({
    guild,
    user,
    moderator,
    reason = 'No reason provided',
    deleteDays = 0,
    proof = null,
    delegatedBan = false,
    auditRequestId = null,
    auditRequestProofId = null
  }) {
    try {
      if (!guild || !user || !moderator) {
        throw new TitanBotError(
          'Missing required parameters',
          ErrorTypes.VALIDATION,
          'Guild, user, and moderator are required'
        );
      }

      // Only a confirmed Unknown Member can skip the target hierarchy check.
      const targetMember = await guild.members.fetch(user.id).catch(error => {
        if (Number(error.code) !== 10007) throw error;
        return null;
      });

      if (targetMember) {
        this.assertModerationHierarchy(moderator, targetMember, 'ban');
      } else {

        const isOwner = guild.ownerId === moderator.id;
        const hasHighPerms = moderator.permissions.has(PermissionFlagsBits.ManageGuild) ||
          (delegatedBan && hasModerationStaffRole(moderator));

        if (!isOwner && !hasHighPerms) {
            throw new TitanBotError(
                'You do not have sufficient permissions to ban users who are not in the server.',
                ErrorTypes.PERMISSION,
                'You need "Manage Server" or "Administrator" permissions to ban users not currently in the guild.'
            );
        }
      }

      const proofId = await prepareProof(guild, 'ban', user.id, moderator.id, proof);
      // Only the request workflow supplies a verified interaction ID. The marker
      // lets recovery confirm a ban was applied without repeating the action.
      const auditReason = /^\d{17,20}$/.test(auditRequestId ?? '')
        ? moderatorAuditReason(moderator.id, reason, auditRequestProofId || proofId, auditRequestId)
        : moderatorAuditReason(moderator.id, reason, proofId);
      const { dmStatus } = await withRemovalNotice(user, { guild, action: 'ban', reason },
        () => guild.members.ban(user.id, { reason: auditReason }));

      const caseId = await logModerationAction({
        client: guild.client,
        guild,
        event: {
          action: 'Member Banned',
          target: `${user.tag} (${user.id})`,
          executor: `${moderator.user.tag} (${moderator.id})`,
          reason,
          metadata: {
            userId: user.id,
            moderatorId: moderator.id,
            permanent: true,
            deleteDays
          },
          channelId: MODERATION_LOG_CHANNEL_ID
        }
      });

      logger.info(`User banned: ${user.tag} by ${moderator.user.tag} in ${guild.name}`);
      
      return {
        caseId,
        user: user.tag,
        reason,
        dmStatus
      };
    } catch (error) {
      logger.error('Error banning user:', error);
      throw error;
    }
  }

  static async kickUser({
    guild,
    member,
    moderator,
    reason = 'No reason provided',
    proof = null
  }) {
    try {
      if (!guild || !member || !moderator) {
        throw new TitanBotError(
          'Missing required parameters',
          ErrorTypes.VALIDATION,
          'Guild, member, and moderator are required'
        );
      }

      this.assertModerationHierarchy(moderator, member, 'kick');

      if (!member.kickable) {
        const targetLabel = getTargetLabel(member);
        throw new TitanBotError(
          'Cannot kick member',
          ErrorTypes.PERMISSION,
          `I cannot kick **${targetLabel}**. They may have **Administrator** permission or a managed/integration role. ` +
          'Ensure my bot role is above theirs in **Server Settings → Roles** and that they do not have Admin.'
        );
      }

      const proofId = await prepareProof(guild, 'kick', member.id, moderator.id, proof);
      const { dmStatus } = await withRemovalNotice(member.user, { guild, action: 'kick', reason },
        () => member.kick(moderatorAuditReason(moderator.id, reason, proofId)));

      const caseId = await logModerationAction({
        client: guild.client,
        guild,
        event: {
          action: 'Member Kicked',
          target: `${member.user.tag} (${member.id})`,
          executor: `${moderator.user.tag} (${moderator.id})`,
          reason,
          metadata: {
            userId: member.id,
            moderatorId: moderator.id
          },
          channelId: MODERATION_LOG_CHANNEL_ID
        }
      });

      logger.info(`User kicked: ${member.user.tag} by ${moderator.user.tag} in ${guild.name}`);
      
      return {
        caseId,
        user: member.user.tag,
        reason,
        dmStatus
      };
    } catch (error) {
      logger.error('Error kicking user:', error);
      throw error;
    }
  }

  static async timeoutUser({
    guild,
    member,
    moderator,
    durationMs,
    reason = 'No reason provided'
  }) {
    try {
      if (!guild || !member || !moderator || !durationMs) {
        throw new TitanBotError(
          'Missing required parameters',
          ErrorTypes.VALIDATION,
          'Guild, member, moderator, and duration are required'
        );
      }

      this.assertModerationHierarchy(moderator, member, 'timeout');

      if (!member.moderatable) {
        const targetLabel = getTargetLabel(member);
        throw new TitanBotError(
          'Cannot timeout member',
          ErrorTypes.PERMISSION,
          `I cannot timeout **${targetLabel}**. They may have **Administrator** permission or a managed/integration role. ` +
          'Ensure my bot role is above theirs in **Server Settings → Roles** and that they do not have Admin.'
        );
      }

      const timedOutMember = await member.timeout(durationMs, moderatorAuditReason(moderator.id, reason));
      const notice = await sendPunishmentNotice(member.user, {
        guild, action: 'timeout', reason, durationMs,
        endsAt: timedOutMember?.communicationDisabledUntilTimestamp ?? Date.now() + durationMs,
      });
      const dmStatus = notice ? 'Delivered' : 'Could not deliver';

      const durationMinutes = Math.floor(durationMs / 60000);
      const caseId = await logModerationAction({
        client: guild.client,
        guild,
        event: {
          action: 'Member Timed Out',
          target: `${member.user.tag} (${member.id})`,
          executor: `${moderator.user.tag} (${moderator.id})`,
          reason,
          duration: `${durationMinutes} minutes`,
          metadata: {
            userId: member.id,
            moderatorId: moderator.id,
            durationMs
          },
          channelId: MODERATION_LOG_CHANNEL_ID
        }
      });

      logger.info(`User timed out: ${member.user.tag} by ${moderator.user.tag} in ${guild.name}`);
      
      return {
        caseId,
        user: member.user.tag,
        duration: durationMinutes,
        reason,
        dmStatus
      };
    } catch (error) {
      logger.error('Error timing out user:', error);
      throw error;
    }
  }

  static async removeTimeoutUser({
    guild,
    member,
    moderator,
    reason = 'Timeout removed by moderator'
  }) {
    try {
      if (!guild || !member || !moderator) {
        throw new TitanBotError(
          'Missing required parameters',
          ErrorTypes.VALIDATION,
          'Guild, member, and moderator are required'
        );
      }

      this.assertModerationHierarchy(moderator, member, 'remove the timeout from');

      if (!member.moderatable) {
        const targetLabel = getTargetLabel(member);
        throw new TitanBotError(
          'Cannot modify member',
          ErrorTypes.PERMISSION,
          `I cannot modify **${targetLabel}**. They may have **Administrator** permission or a managed/integration role. ` +
          'Ensure my bot role is above theirs in **Server Settings → Roles**.'
        );
      }

      if (!member.isCommunicationDisabled()) {
        throw new TitanBotError(
          'User not timed out',
          ErrorTypes.VALIDATION,
          `${member.user.tag} is not currently timed out`
        );
      }

      await member.timeout(null, reason);

      await logModerationAction({
        client: guild.client,
        guild,
        event: {
          action: 'Member Untimeouted',
          target: `${member.user.tag} (${member.id})`,
          executor: `${moderator.user.tag} (${moderator.id})`,
          reason,
          metadata: {
            userId: member.id,
            moderatorId: moderator.id
          }
        }
      });

      logger.info(`Timeout removed: ${member.user.tag} by ${moderator.user.tag} in ${guild.name}`);
      
      return {
        user: member.user.tag
      };
    } catch (error) {
      logger.error('Error removing timeout:', error);
      throw error;
    }
  }

  static async unbanUser({
    guild,
    user,
    moderator,
    reason = 'No reason provided'
  }) {
    try {
      if (!guild || !user || !moderator) {
        throw new TitanBotError(
          'Missing required parameters',
          ErrorTypes.VALIDATION,
          'Guild, user, and moderator are required'
        );
      }

      const bans = await guild.bans.fetch();
      const banInfo = bans.get(user.id);

      if (!banInfo) {
        throw new TitanBotError(
          'User not banned',
          ErrorTypes.VALIDATION,
          `${user.tag} is not currently banned from this server`
        );
      }

      await guild.members.unban(user.id, reason);

      const caseId = await logModerationAction({
        client: guild.client,
        guild,
        event: {
          action: 'Member Unbanned',
          target: `${user.tag} (${user.id})`,
          executor: `${moderator.user.tag} (${moderator.id})`,
          reason,
          metadata: {
            userId: user.id,
            moderatorId: moderator.id
          }
        }
      });

      logger.info(`User unbanned: ${user.tag} by ${moderator.user.tag} in ${guild.name}`);
      
      return {
        caseId,
        user: user.tag,
        reason
      };
    } catch (error) {
      logger.error('Error unbanning user:', error);
      throw error;
    }
  }
}
