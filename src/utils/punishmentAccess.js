// Shared access policy for moderation commands and their owner-bound warning controls.
const MODERATION_COMMAND_ROLE_IDS = new Set([
  '1513634231480483991',
  ...(process.env.MODERATION_COMMAND_ROLE_IDS || '').split(',').map(id => id.trim()).filter(Boolean),
]);

export function hasModerationStaffRole(member) {
  return Boolean(member && !member.user?.bot && member.roles?.cache?.some(role =>
    MODERATION_COMMAND_ROLE_IDS.has(role.id) || role.name === 'Staff'
  ));
}

// Discord already enforces the application-command ACL for real slash
// invocations. Prefix invocations must still satisfy the previous native/
// configured-moderator requirement. Components are allowed only when the
// caller separately verifies that they belong to the authorized opener.
export function canUsePunishmentCommand(interaction, nativeAccess, { allowComponents = false } = {}) {
  if (!interaction?.guild || !interaction.member || interaction.member.user?.bot) return false;
  if (nativeAccess) return true;
  if (interaction._isPrefixCommand || !hasModerationStaffRole(interaction.member)) return false;
  if (interaction.isChatInputCommand?.() === true) return true;
  return allowComponents && (
    interaction.isButton?.() === true ||
    interaction.isStringSelectMenu?.() === true ||
    interaction.isUserSelectMenu?.() === true ||
    interaction.isModalSubmit?.() === true
  );
}
