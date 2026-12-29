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

📝 **13. Application Check**
- If you have read these rules, enter **43934** when asked in your staff or builder application.

📖 **14. Follow Discord's Terms of Service**
- https://discord.com/terms
- https://discord.com/guidelines

━━━━━━━━━━━━━━━━━━━━

**Important Notice**

Use common sense and do not attempt to exploit loopholes. Staff reserve the right to take appropriate action against behavior that negatively affects the community, even if it is not explicitly listed above.

Help us keep Tiger Market safe, trustworthy, professional, and enjoyable for everyone.

**Thank you for being part of Tiger Market! 🐯**`;

const revision = 3;
const heading = /\b13\s*[.)]\s*(?:staff\s+)?application\s+check\b/i;

function updateCheck(text) {
  return text.replace(heading, '13. Application Check')
    .replace(/(43934[^\r\n]*?\byour\s+)staff application\b/i, '$1staff or builder application');
}

let inFlight = null;

async function saveState(db, state) {
  // The local JSON fallback persists this before resolving; PostgreSQL
  // returns false if its write could not be completed. Never send on failure.
  if (await db.set(RULES_POST_KEY, state) !== true) {
    throw new Error('Could not persist the one-time rules post state.');
  }
}

async function findExistingPost(channel, botUserId, savedId) {
  let before;
  let current;
  let unrecognized = false;
  for (;;) {
    const page = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    const messages = [...page.values()];
    for (const message of messages) {
      if (message.author?.id !== botUserId) continue;
      const description = message.embeds?.[0]?.description ?? '';
      if (message.id !== savedId && !(/Tiger Market/i.test(description) && /Server Rules/i.test(description))) continue;
      if (message.embeds?.length !== 1 || !heading.test(description) || !description.includes('43934')) {
        unrecognized = true;
        continue;
      }
      // A previous startup may have posted a second copy. Prefer the outdated one.
      if (updateCheck(description) !== description) return message;
      current ??= message;
    }
    if (messages.length < 100) {
      if (!current && unrecognized) throw new Error('Found a possible rules post but could not identify rule 13 safely.');
      return current;
    }
    const oldest = messages.reduce((id, message) =>
      id === null || BigInt(message.id) < BigInt(id) ? message.id : id, null);
    if (!oldest || (before && BigInt(oldest) >= BigInt(before))) {
      throw new Error('Could not safely verify the rules channel history.');
    }
    before = oldest;
  }
}

export function postRulesOnce(client, log = logger, verifyLive = false) {
  if (inFlight) return inFlight;
  const operation = (async () => {
    const db = client.db;
    if (!db || typeof db.getDurable !== 'function' || typeof db.set !== 'function' ||
        db.getStatus?.().isPersistent === false) {
      throw new Error('Persistent storage is unavailable; the rules panel will not be posted.');
    }

    const marker = await db.getDurable(RULES_POST_KEY, null);
    if (!verifyLive && marker?.state === 'posted' && marker.revision === revision) return { status: 'already-posted', messageId: marker.messageId };

    const channel = await client.channels.fetch(RULES_CHANNEL_ID);
    if (!client.user?.id || channel?.id !== RULES_CHANNEL_ID || !channel.guildId ||
        !channel.isTextBased?.() || !channel.isSendable?.() || !channel.messages?.fetch) {
      throw new Error(`Rules channel ${RULES_CHANNEL_ID} is not a sendable server channel.`);
    }
    const permissions = channel.permissionsFor?.(channel.guild.members.me);
    if (!permissions?.has([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.ReadMessageHistory,
    ])) {
      throw new Error('Rules channel requires View Channel and Read Message History.');
    }

    const embed = new EmbedBuilder().setColor(0xf59e0b).setDescription(RULES_TEXT);
    const payload = { embeds: [embed], allowedMentions: { parse: [] } };
    const markPosted = messageId => saveState(db, { state: 'posted', revision, channelId: RULES_CHANNEL_ID, messageId });

    // Resume cleanup if a restart interrupted a replacement.
    async function finishReplacement(oldId, newId) {
      try {
        await channel.messages.delete(oldId);
      } catch (error) {
        if (error.code !== 10008) throw error;
      }
      await markPosted(newId);
      return { status: 'replaced', messageId: newId };
    }
    if (marker?.state === 'replacing') return finishReplacement(marker.oldId, marker.messageId);

    const existing = await findExistingPost(channel, client.user.id, marker?.messageId);
    if (existing) {
      const original = existing.embeds[0];
      const description = updateCheck(original.description);
      if (description !== original.description) {
        payload.embeds = [{ ...(original.toJSON?.() ?? original), description }];
        try {
          const result = await existing.edit(payload);
          if (result?.embeds?.[0]?.description !== description) {
            throw new Error(`Discord did not confirm rule 13 on message ${existing.id}.`);
          }
        } catch (error) {
          // Only replace on a definite edit rejection. A timeout may mean the edit succeeded.
          if (![400, 403].includes(error.status) && error.code !== 10008) throw error;
          if (existing.content || existing.attachments?.size || existing.components?.length) throw error;
          const replacement = await channel.send({ ...payload, nonce: 'tm-server-rules-v2', enforceNonce: true });
          await saveState(db, { state: 'replacing', oldId: existing.id, messageId: replacement.id });
          return finishReplacement(existing.id, replacement.id);
        }
        await markPosted(existing.id);
        log.info(`Updated Tiger Market rules message ${existing.id} in place.`);
        return { status: 'edited', messageId: existing.id };
      }
      if (marker?.revision !== revision || marker.messageId !== existing.id) await markPosted(existing.id);
      return { status: 'already-posted', messageId: existing.id };
    }

    // If a previous process reserved the send but was interrupted, absence of
    // a matching message does not prove it was never sent (it may be deleted).
    // Fail closed rather than sending a possible duplicate.
    if (marker !== null) {
      log.warn('Tiger Market rules panel: a prior send attempt is unresolved; not reposting automatically.');
      return { status: 'uncertain' };
    }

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
    await markPosted(message.id);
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
      const result = await postRulesOnce(client, logger, true);
      logger.info(`Tiger Market rule 13 check in ${RULES_CHANNEL_ID}: ${result.status} (${result.messageId ?? 'no matching message'}).`);
    } catch (error) {
      logger.warn(`Tiger Market rules panel was not completed: ${error.message}`);
    }
  },
};
