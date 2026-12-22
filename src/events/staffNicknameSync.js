import { logger } from '../utils/logger.js';

// Highest to lowest. Only these six Tiger Market roles are managed.
export const STAFF_NICKNAME_RANKS = Object.freeze([
  ['1584367528015306812', 'Sr | Mod'],
  ['1529312315504197822', 'Mod'],
  ['1536862034283593738', 'Jr | Mod'],
  ['1584367906718875748', 'Sr | Helper'],
  ['1505252058591138004', 'Helper'],
  ['1536860897509900389', 'Jr | Helper'],
].map(Object.freeze));

export function getStaffNicknameRank(member) {
  return STAFF_NICKNAME_RANKS.find(([id]) => member?.roles?.cache?.has(id))?.[1] ?? null;
}

export function buildStaffNickname(rank, displayName) {
  if (!rank || !displayName) return null;
  const prefix = `${rank} `;
  // Keep Discord's 32-character limit without splitting a surrogate pair.
  let name = '';
  for (const character of displayName) {
    if (prefix.length + name.length + character.length > 32) break;
    name += character;
  }
  return prefix + name.trimEnd();
}

export function registerStaffNicknameSync(client, log = logger) {
  const pending = new Map();
  const guildScans = new Map();

  function isTargetGuild(guild) {
    return STAFF_NICKNAME_RANKS.some(([id]) => guild.roles.cache.has(id));
  }

  // Serialise writes per member and re-read current cached state at execution
  // time, so rapid role changes cannot leave an older rank as the final name.
  function enqueue(member, clearFormerRank = false) {
    const key = `${member.guild.id}:${member.id}`;
    const previous = pending.get(key) ?? Promise.resolve();
    const task = previous.then(async () => {
      const current = member.guild.members.cache.get(member.id);
      if (!current || current.user.bot) return 'skipped';

      const rank = getStaffNicknameRank(current);
      if (!rank && !clearFormerRank) return 'skipped';
      // User.displayName is the profile display name, NEVER GuildMember.displayName
      // (which would return a nickname). Discord falls back to username if no
      // global display name is set.
      const target = rank ? buildStaffNickname(rank, current.user.displayName) : null;
      if (current.nickname === target) return 'unchanged';

      if (!current.manageable || !current.guild.members.me?.permissions.has('ManageNicknames')) {
        log.warn(`Staff nickname sync: cannot manage member ${current.id} in guild ${current.guild.id}; check Manage Nicknames and role hierarchy.`);
        return 'blocked';
      }

      await current.setNickname(target, 'Automatic staff rank nickname sync');
      return 'updated';
    }).catch(error => {
      log.warn(`Staff nickname sync failed for ${key}: ${error.message}`);
      return 'failed';
    }).finally(() => {
      if (pending.get(key) === task) pending.delete(key);
    });
    pending.set(key, task);
    return task;
  }

  async function scanGuild(guild) {
    if (!guild.available || !isTargetGuild(guild)) return;
    if (guildScans.has(guild.id)) return guildScans.get(guild.id);
    const task = (async () => {
      let members;
      try {
        // Fetch the entire guild, not just the online/cached members.
        members = await guild.members.fetch();
      } catch (error) {
        log.warn(`Staff nickname startup fetch failed for guild ${guild.id}; syncing cached staff only: ${error.message}`);
        members = guild.members.cache;
      }
      const counts = { updated: 0, unchanged: 0, skipped: 0, blocked: 0, failed: 0 };
      for (const member of members.values()) {
        if (member.user.bot || !getStaffNicknameRank(member)) continue;
        const result = await enqueue(member);
        counts[result]++;
      }
      log.info(`Staff nickname sync for guild ${guild.id}: ${counts.updated} updated, ${counts.unchanged} already correct, ${counts.blocked} blocked, ${counts.failed} failed.`);
    })().catch(error => {
      log.warn(`Staff nickname guild scan failed for ${guild.id}: ${error.message}`);
    }).finally(() => guildScans.delete(guild.id));
    guildScans.set(guild.id, task);
    return task;
  }

  // Register before running the initial scan so changes during startup are
  // still handled. Existing bot events/loggers remain completely untouched.
  client.on('guildMemberUpdate', (oldMember, newMember) => {
    const previousRank = getStaffNicknameRank(oldMember);
    const rank = getStaffNicknameRank(newMember);
    if (rank || previousRank) void enqueue(newMember, Boolean(previousRank && !rank));
  });

  client.on('guildMemberAdd', member => {
    if (getStaffNicknameRank(member)) void enqueue(member);
  });

  client.on('userUpdate', (oldUser, newUser) => {
    if (oldUser.displayName === newUser.displayName || newUser.bot) return;
    for (const guild of client.guilds.cache.values()) {
      const member = guild.members.cache.get(newUser.id);
      if (getStaffNicknameRank(member)) void enqueue(member);
    }
  });

  // Reconcile staff when a target guild becomes available after an outage.
  client.on('guildAvailable', guild => { void scanGuild(guild); });
  client.on('guildCreate', guild => { void scanGuild(guild); });

  return Promise.all([...client.guilds.cache.values()].map(scanGuild));
}

export default {
  name: 'clientReady',
  once: true,
  async execute(client) {
    await registerStaffNicknameSync(client);
  },
};
