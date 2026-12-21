// Discord's native ephemeral reply flag (1 << 6) is also used for any
// follow-up, so success messages never become public after a deleted reply.
export const PRIVATE_MODERATION_REPLY = Object.freeze({ flags: 1 << 6 });

export async function confirmModerationAction(interaction, message, logger = console) {
  const payload = { content: `✅ ${message}`, allowedMentions: { parse: [] } };
  const privatePayload = { ...payload, ...PRIVATE_MODERATION_REPLY };
  try {
    // A text/prefix command cannot create an ephemeral Discord interaction.
    // A private DM to the invoking moderator is the equivalent; never fall back
    // to posting the punishment confirmation in the command channel.
    if (interaction._isPrefixCommand) {
      await interaction.user.send(payload);
      interaction.replied = true;
      return true;
    }
    if (!interaction.deferred && !interaction.replied) {
      await interaction.reply(privatePayload);
      return true;
    }
    if (interaction.ephemeral === true) {
      try {
        await interaction.editReply({ ...payload, embeds: [], components: [] });
        return true;
      } catch (error) {
        // The moderator may have already dismissed the original reply.
        if (error?.code !== 10008 && error?.name !== 'InteractionNotReplied') throw error;
      }
    } else {
      // Never edit a pre-existing public acknowledgement into a punishment
      // confirmation. This is a defensive fallback if a wrapper deferred first.
      await interaction.deleteReply().catch(() => {});
      // Discord can inherit the visibility of a deferred original response
      // for its first follow-up. Use DM instead of risking any public reply.
      await interaction.user.send(payload);
      return true;
    }
    await interaction.followUp(privatePayload);
    return true;
  } catch (error) {
    logger.warn?.('Could not deliver private moderation confirmation:', error?.message);
    return false;
  }
}
