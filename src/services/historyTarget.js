// User options are convenient for current members. Raw IDs also work after
// a departure, ban or account deletion, without fetching a GuildMember.
export function addHistoryOptions(command, optionName) {
  return command
    .addUserOption(option => option.setName(optionName).setDescription('Select a user or enter user_id instead'))
    .addStringOption(option => option.setName('user_id').setDescription('Discord user ID, including former members'));
}

export function historyTarget(interaction, optionName) {
  const user = interaction.options.getUser(optionName);
  const raw = interaction.options.getString('user_id')?.trim();
  if (user && (!raw || interaction._isPrefixCommand)) return user;
  if (user || !raw) return null;
  const id = /^(?:<@!?(\d{17,20})>|(\d{17,20}))$/.exec(raw);
  if (!id) return null;
  const userId = id[1] || id[2];
  return interaction.client?.users?.cache?.get(userId) ??
    { id: userId, username: userId, tag: userId };
}

export const HISTORY_INPUT_ERROR = 'Select one user or enter their Discord ID in user_id.';
