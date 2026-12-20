import { createHash } from 'node:crypto';

export const SPONSOR_LOG_CHANNEL_ID = '1584355125655375973';
// Minimum cumulative in-game sponsorship for each mutually exclusive tier.
export const SPONSOR_TIERS = Object.freeze([
  { roleId: '1545125607585615872', minimum: 25_000_000n },
  { roleId: '1545125744244564060', minimum: 50_000_000n },
  { roleId: '1545125915959496755', minimum: 100_000_000n },
  { roleId: '1545126005675524136', minimum: 500_000_000n },
]);

const MAX_BALANCE = 10n ** 30n - 1n;
const MULTIPLIERS = { k: 1_000n, m: 1_000_000n, b: 1_000_000_000n, t: 1_000_000_000_000n };
const format = new Intl.NumberFormat('en-US');

export class SponsorInputError extends Error {}

// Exact integer parsing: never add floating-point rounding errors to balances.
export function parseSponsorAmount(raw) {
  const input = String(raw ?? '').trim();
  if (!input || input.length > 60) throw new SponsorInputError('Enter a positive whole-money amount such as 25M, 1.5B or 1T.');
  const match = input.match(/^((?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]+)?|\.[0-9]+)\s*([kmbt])?$/i);
  if (!match) throw new SponsorInputError('Invalid amount. Use K, M, B, T, or a positive number (for example 25m).');
  const [whole, fraction = ''] = match[1].replace(/,/g, '').split('.');
  const numerator = BigInt((whole || '0') + fraction);
  const divisor = 10n ** BigInt(fraction.length);
  const scaled = numerator * (MULTIPLIERS[match[2]?.toLowerCase()] ?? 1n);
  if (scaled % divisor !== 0n) throw new SponsorInputError('The amount must represent whole money units.');
  const amount = scaled / divisor;
  if (amount <= 0n || amount > MAX_BALANCE) throw new SponsorInputError('The amount must be positive and within the supported balance range.');
  return amount;
}

export function formatSponsorMoney(value) { return '$' + format.format(BigInt(value)); }

export function getSponsorSummary(balances, userId) {
  const total = BigInt(balances[userId] ?? '0');
  const current = [...SPONSOR_TIERS].reverse().find(tier => total >= tier.minimum) || null;
  const next = SPONSOR_TIERS.find(tier => total < tier.minimum) || null;
  const funded = Object.values(balances).map(value => BigInt(value)).filter(value => value > 0n);
  const rank = total > 0n ? 1 + funded.filter(value => value > total).length : null;
  return {
    total: total.toString(),
    tierId: current?.roleId || null,
    nextTierId: next?.roleId || null,
    remaining: String(next ? next.minimum - total : 0n),
    progress: next ? Number((total * 100n) / next.minimum) : 100,
    rank, sponsorCount: funded.length,
  };
}

export function applySponsorTransaction(state, { id, type, userId, actorId, amount, timestamp = Date.now() }) {
  if (!['add', 'remove'].includes(type)) throw new SponsorInputError('Invalid sponsor action.');
  const existing = state.transactions.find(tx => tx.id === id);
  if (existing) return existing;
  const value = BigInt(amount);
  if (value <= 0n || value > MAX_BALANCE) throw new SponsorInputError('Enter a valid positive amount.');
  const before = BigInt(state.balances[userId] ?? '0');
  if (type === 'remove' && value > before) {
    throw new SponsorInputError(`Cannot remove ${formatSponsorMoney(value)}: this member has only ${formatSponsorMoney(before)} sponsored.`);
  }
  const after = type === 'add' ? before + value : before - value;
  if (after > MAX_BALANCE) throw new SponsorInputError('That amount exceeds the maximum supported cumulative balance.');
  const previousTier = getSponsorSummary(state.balances, userId).tierId;
  state.balances[userId] = after.toString();
  const summary = getSponsorSummary(state.balances, userId);
  const operation = {
    id, type, userId, actorId, amount: value.toString(), before: before.toString(),
    after: after.toString(), previousTier, ...summary, timestamp,
    roleStatus: 'Pending role update', logSent: false,
  };
  state.transactions.push(operation);
  state.pendingRoles[userId] = 'pending';
  return operation;
}

const roleMention = id => id ? `<@&${id}>` : 'None';
const userMention = id => `<@${id}> (\`${id}\`)`;

export function buildSponsorEmbed(operation) {
  const added = operation.type === 'add';
  const filled = Math.floor(operation.progress / 10);
  const progressBar = '▰'.repeat(filled) + '▱'.repeat(10 - filled);
  const change = `${added ? '+' : '−'}${formatSponsorMoney(operation.amount)}`;
  const progressText = operation.nextTierId
    ? `${progressBar} **${operation.progress}%**\n${formatSponsorMoney(operation.remaining)} remaining to ${roleMention(operation.nextTierId)}`
    : `${progressBar} **100%**\nHighest sponsor tier reached.`;
  return {
    color: added ? 0xf1b928 : 0xed4245,
    title: added ? '🏆 Sponsorship Added' : '🔻 Sponsorship Removed',
    description: `**Sponsor balance: ${formatSponsorMoney(operation.after)}**\n${progressText}`,
    fields: [
      { name: 'Sponsor', value: userMention(operation.userId), inline: true },
      { name: 'Recorded by', value: userMention(operation.actorId), inline: true },
      { name: added ? 'Amount added' : 'Amount removed', value: change, inline: true },
      { name: 'Previous balance', value: formatSponsorMoney(operation.before), inline: true },
      { name: 'Rank', value: operation.rank ? `#${operation.rank} of ${operation.sponsorCount}` : 'Not ranked', inline: true },
      { name: 'Previous tier', value: roleMention(operation.previousTier), inline: true },
      { name: 'Earned tier', value: roleMention(operation.tierId), inline: true },
      { name: 'Next tier', value: operation.nextTierId ? roleMention(operation.nextTierId) : 'Highest tier', inline: true },
      { name: 'Role update', value: operation.roleStatus, inline: false },
    ],
    timestamp: new Date(operation.timestamp).toISOString(),
    footer: { text: `Tiger Market • Sponsor transaction ${operation.id}` },
  };
}

export class SponsorService {
  constructor(logger = console) {
    this.logger = logger;
    this.locks = new Map();
    this.timer = null;
  }

  isTargetGuild(guild) {
    return Boolean(guild?.channels?.cache?.has(SPONSOR_LOG_CHANNEL_ID) ||
      SPONSOR_TIERS.some(tier => guild?.roles?.cache?.has(tier.roleId)));
  }

  key(guild) { return `sponsor_ledger_v1_${guild.id}`; }

  async state(guild) {
    const db = guild.client.db;
    const stored = typeof db.getDurable === 'function'
      ? await db.getDurable(this.key(guild)) : await db.get(this.key(guild));
    if (!stored) return { balances: {}, transactions: [], pendingRoles: {} };
    if (!stored.balances || !Array.isArray(stored.transactions) || !stored.pendingRoles) {
      throw new Error('Sponsor ledger is malformed; refusing to overwrite existing sponsorship data.');
    }
    // File-backed storage can return a reference; never mutate the previous
    // saved state until a complete ledger write has been attempted.
    return structuredClone(stored);
  }

  async save(guild, state) {
    const saved = await guild.client.db.set(this.key(guild), structuredClone(state));
    if (saved === false) throw new Error('Sponsor ledger write failed');
  }

  lock(guild, task) {
    const previous = this.locks.get(guild.id) || Promise.resolve();
    const next = previous.catch(() => {}).then(task);
    this.locks.set(guild.id, next);
    return next.finally(() => {
      if (this.locks.get(guild.id) === next) this.locks.delete(guild.id);
    });
  }

  async syncRoles(guild, userId, balance, suppliedMember = null) {
    const wanted = getSponsorSummary({ [userId]: balance }, userId).tierId;
    let member = suppliedMember;
    try {
      member ||= await guild.members.fetch({ user: userId, force: true });
      if (!member) return { status: 'Member not in server; will sync on rejoin', unavailable: true };
      const owned = SPONSOR_TIERS.filter(tier => member.roles.cache.has(tier.roleId));
      // Add the earned tier before removing the previous one. Use individual
      // role API requests so unrelated roles are never replaced.
      if (wanted && !member.roles.cache.has(wanted)) {
        const role = guild.roles.cache.get(wanted) || await guild.roles.fetch(wanted);
        if (!role || role.editable === false) throw new Error(`Sponsor tier ${wanted} is missing or above the bot`);
        await member.roles.add(wanted, 'TigerBot cumulative sponsorship tier');
      }
      for (const tier of owned) {
        if (tier.roleId !== wanted) await member.roles.remove(tier.roleId, 'TigerBot cumulative sponsorship tier');
      }
      return { status: 'Applied', success: true };
    } catch (error) {
      if (Number(error?.code) === 10007) {
        return { status: 'Member not in server; will sync on rejoin', unavailable: true };
      }
      this.logger.error(`Sponsor role sync failed for ${userId}:`, error);
      return { status: 'Pending — check Manage Roles and role hierarchy' };
    }
  }

  async syncTrackedMember(guild, state, userId, member = null) {
    const result = await this.syncRoles(guild, userId, state.balances[userId], member);
    if (result.success) delete state.pendingRoles[userId];
    else state.pendingRoles[userId] = result.unavailable ? 'unavailable' : 'pending';
    // Do not change old historical rank/balance snapshots. Only update the
    // unsent transaction for the member's most recent balance.
    const latest = state.transactions.findLast(tx => tx.userId === userId);
    if (latest && !latest.logSent) latest.roleStatus = result.status;
    await this.save(guild, state);
    return result.status;
  }

  async flushLocked(guild, state) {
    const unsent = state.transactions.filter(tx => !tx.logSent);
    if (!unsent.length) return;
    const channel = guild.channels.cache.get(SPONSOR_LOG_CHANNEL_ID) ||
      await guild.channels.fetch(SPONSOR_LOG_CHANNEL_ID).catch(() => null);
    if (!channel?.isTextBased() || typeof channel.send !== 'function' || channel.guildId !== guild.id) {
      this.logger.warn?.('Sponsor log channel unavailable; transactions retained for retry.');
      return;
    }
    for (const tx of unsent) {
      try {
        const nonce = createHash('sha256').update(tx.id).digest('hex').slice(0, 24);
        await channel.send({ embeds: [buildSponsorEmbed(tx)], allowedMentions: { parse: [] }, nonce, enforceNonce: true });
        tx.logSent = true;
        await this.save(guild, state);
      } catch (error) {
        this.logger.error('Sponsor log delivery failed; will retry:', error);
        // An unsaved receipt may be replayed; the stable message nonce protects
        // recent retry deliveries from duplicates.
        tx.logSent = false;
        break;
      }
    }
  }

  async change(guild, transaction) {
    if (!this.isTargetGuild(guild)) throw new SponsorInputError('Sponsorship commands are for Tiger Market only.');
    return this.lock(guild, async () => {
      const state = await this.state(guild);
      const existing = state.transactions.find(tx => tx.id === transaction.id);
      if (existing) {
        await this.flushLocked(guild, state);
        return { ...existing };
      }
      const operation = applySponsorTransaction(state, transaction);
      // Commit the balance, pending role update, and immutable log snapshot in
      // one persistent write before any external Discord side effects.
      await this.save(guild, state);
      try {
        await this.syncTrackedMember(guild, state, transaction.userId);
        await this.flushLocked(guild, state);
      } catch (error) {
        this.logger.error('Sponsor balance saved; follow-up work will retry:', error);
      }
      return { ...operation };
    });
  }

  async reconcile(guild, all = false) {
    if (!this.isTargetGuild(guild)) return;
    return this.lock(guild, async () => {
      const state = await this.state(guild);
      const ids = all ? Object.keys(state.balances) : Object.keys(state.pendingRoles);
      for (const userId of ids) {
        if (state.pendingRoles[userId] === 'unavailable' && !guild.members.cache.has(userId)) continue;
        await this.syncTrackedMember(guild, state, userId, all ? guild.members.cache.get(userId) : null);
      }
      await this.flushLocked(guild, state);
    });
  }

  async onMemberJoin(member) {
    const guild = member.guild;
    if (!this.isTargetGuild(guild)) return;
    await this.lock(guild, async () => {
      const state = await this.state(guild);
      if (!Object.hasOwn(state.balances, member.id)) return;
      await this.syncTrackedMember(guild, state, member.id, member);
      await this.flushLocked(guild, state);
    }).catch(error => this.logger.error('Sponsor rejoin sync failed:', error));
  }

  start(client) {
    if (this.timer) return;
    let initial = true;
    const tick = async () => {
      try {
        for (const guild of client.guilds.cache.values()) {
          if (guild.available && this.isTargetGuild(guild)) {
            await this.reconcile(guild, initial).catch(error => this.logger.error('Sponsor reconciliation failed:', error));
          }
        }
      } finally {
        initial = false;
        this.timer = setTimeout(tick, 30_000);
        this.timer.unref?.();
      }
    };
    this.timer = setTimeout(tick, 0);
    this.timer.unref?.();
  }
}
export const sponsorService = new SponsorService();
