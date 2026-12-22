import { EmbedBuilder, PermissionFlagsBits } from 'discord.js';
import { logger } from '../utils/logger.js';

export const RULES_CHANNEL_ID = '1504917618736500807';
// A versioned, non-expiring record in TigerBot's normal persistent store.
export const RULES_POST_KEY = `temp:tiger-market:rules-post:${RULES_CHANNEL_ID}:v1`;
const POST_NONCE = 'tm-server-rules-v1';

export const RULES_TEXT = `# 🐯 Tiger Market | Server Rules

Welcome to Tiger Market! Please read and follow all rules to help maintain a safe, professional, and trustworthy community.

**Please note:** This is an English-only server.

🤝 **1. Be Respectful**
- No harassment, bullying, discrimination, or excessive pinging.
- Treat all members with respect in text and voice channels.

🔞 **2. Keep It SFW**
- No NSFW content, gore, illegal content, or inappropriate behavior.
- Keep conversations appropriate for everyone.

🚫 **3. No Spam or Advertising**
- No spamming, mass pinging, or unauthorized advertisements.
- Do not promote Discord servers, social media, products, or services without permission.

🔐 **4. Respect Privacy**
- No doxxing or sharing personal information, private photos, addresses, or Minecraft coordinates without permission.

💬 **5. Use Channels Correctly**
- Use each channel for its intended purpose.
- Keep public conversations in English.

🎙️ **6. Voice Chat Etiquette**
- No screaming, loud music, disruptive soundboards, or excessive background noise.
- Do not intentionally interrupt or disrupt conversations.

🛡️ **7. Respect Staff**
- Follow staff instructions.
- If you disagree with a decision, submit a ticket and discuss it respectfully.
- Only ping staff for valid reasons.
- Do not impersonate staff members.

🚷 **8. No Punishment Evasion**
- Alternate accounts require staff approval.
- Do not bypass bans, timeouts, or other punishments.
- Do not rejoin voice channels after being removed by staff without permission.

⚠️ **9. No Harmful Behavior**
- No racism, sexism, homophobia, slurs, or discriminatory remarks.
- Threats or encouragement of violence are prohibited.
- No unnecessary drama, trolling, or intentional disruption.
- Cheating or promoting cheats is prohibited.

💰 **10. Marketplace Integrity**
- Scamming, dishonest trading, and fake payment proof are strictly prohibited.
- Use appropriate tickets and trading channels when conducting business.

📅 **11. Age Requirement**
- You must be at least 13 years old and meet Discord's minimum age requirement.

🎫 **12. Ticket Etiquette**
- Do not repeatedly ping staff in tickets.
- Pinging staff more than once will result in your ticket being closed.
- If this occurs in a giveaway claim ticket, your prize will be forfeited.

📝 **13. Staff Application Check**
- If you have read these rules, enter **43934** when asked in your staff application.

📖 **14. Follow Discord's Terms of Service**
- https://discord.com/terms
- https://discord.com/guidelines

━━━━━━━━━━━━━━━━━━━━

**Important Notice**

Use common sense and do not attempt to exploit loopholes. Staff reserve the right to take appropriate action against behavior that negatively affects the community, even if it is not explicitly listed above.

Help us keep Tiger Market safe, trustworthy, professional, and enjoyable for everyone.

**Thank you for being part of Tiger Market! 🐯**`;

let inFlight = null;

async function saveState(db, state) {
  // The local JSON fallback persists this before resolving; PostgreSQL
  // returns false if its write could not be completed. Never send on failure.
  if (await db.set(RULES_POST_KEY, state) !== true) {
    throw new Error('Could not persist the one-time rules post state.');
  }
}

async function findExistingPost(channel, botUserId) {
  let before;
  for (;;) {
    const page = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    const messages = [...page.values()];
    const existing = messages.find(message => message.author?.id === botUserId &&
      message.embeds?.some(embed => embed.description === RULES_TEXT));
    if (existing) return existing;
    if (messages.length < 100) return null;
    const oldest = messages.reduce((id, message) =>
      id === null || BigInt(message.id) < BigInt(id) ? message.id : id, null);
    if (!oldest || (before && BigInt(oldest) >= BigInt(before))) {
      throw new Error('Could not safely verify the rules channel history.');
    }
    before = oldest;
  }
}

export function postRulesOnce(client, log = logger) {
  if (inFlight) return inFlight;
  const operation = (async () => {
    const db = client.db;
    if (!db || typeof db.getDurable !== 'function' || typeof db.set !== 'function' ||
        db.getStatus?.().isPersistent === false) {
      throw new Error('Persistent storage is unavailable; the rules panel will not be posted.');
    }

    const marker = await db.getDurable(RULES_POST_KEY, null);
    if (marker?.state === 'posted') return { status: 'already-posted', messageId: marker.messageId };

    const channel = await client.channels.fetch(RULES_CHANNEL_ID);
    if (!client.user?.id || channel?.id !== RULES_CHANNEL_ID || !channel.guildId ||
        !channel.isTextBased?.() || !channel.isSendable?.() || !channel.messages?.fetch) {
      throw new Error(`Rules channel ${RULES_CHANNEL_ID} is not a sendable server channel.`);
    }
    const permissions = channel.permissionsFor?.(channel.guild.members.me);
    if (!permissions?.has([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.ReadMessageHistory,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
    ])) {
      throw new Error('Rules channel requires View Channel, Read Message History, Send Messages and Embed Links.');
    }

    // Recover an already-published matching panel if the final database write
    // failed or the persistent store was moved. Never delete existing messages.
    const existing = await findExistingPost(channel, client.user.id);
    if (existing) {
      await saveState(db, { state: 'posted', messageId: existing.id, channelId: RULES_CHANNEL_ID });
      return { status: 'already-posted', messageId: existing.id };
    }

    // If a previous process reserved the send but was interrupted, absence of
    // a matching message does not prove it was never sent (it may be deleted).
    // Fail closed rather than sending a possible duplicate.
    if (marker !== null) {
      log.warn('Tiger Market rules panel: a prior send attempt is unresolved; not reposting automatically.');
      return { status: 'uncertain' };
    }

    const embed = new EmbedBuilder().setColor(0xf59e0b).setDescription(RULES_TEXT);
    await saveState(db, { state: 'sending', channelId: RULES_CHANNEL_ID, startedAt: Date.now() });

    let message;
    try {
      message = await channel.send({
        embeds: [embed],
        allowedMentions: { parse: [] },
        nonce: POST_NONCE,
        enforceNonce: true,
      });
    } catch (error) {
      // An explicit Discord rejection cannot have created the message; permit
      // a future startup to try after the error is fixed. For network timeouts
      // or ambiguous errors, keep the reservation so it cannot double-post.
      if ([400, 401, 403, 404].includes(error?.status) && typeof db.delete === 'function') {
        await db.delete(RULES_POST_KEY);
      }
      throw error;
    }

    if (!message?.id) throw new Error('Discord did not confirm a message ID; not retrying automatically.');
    await saveState(db, { state: 'posted', channelId: RULES_CHANNEL_ID, messageId: message.id });
    log.info(`Tiger Market rules panel posted once in ${RULES_CHANNEL_ID} (${message.id}).`);
    return { status: 'posted', messageId: message.id };
  })().finally(() => {
    if (inFlight === operation) inFlight = null;
  });
  inFlight = operation;
  return operation;
}

export default {
  name: 'clientReady',
  once: true,
  async execute(client) {
    try {
      await postRulesOnce(client);
    } catch (error) {
      logger.warn(`Tiger Market rules panel was not completed: ${error.message}`);
    }
  },
};
