import { logger } from '../utils/logger.js';

// LOA temporarily overrides rank without changing the normal hierarchy cutoff.
const LOA_ROLE_ID = '1584366241689239632';
const LOA = 'LOA';

function hasLoaNickname(member) {
  return member.guild.roles.cache.has(LOA_ROLE_ID) && member.nickname?.startsWith(LOA + ' | ');
}

export const STAFF_NICKNAME_RANKS = Object.freeze([
  ['1584367040930517205', 'Sr Admin'],
  ['1526333765633441943', 'Admin'],
  ['1536862219407597660', 'Jr Admin'],
  ['1584367528015306812', 'Sr Mod'],
  ['1529312315504197822', 'Mod'],
  ['1536862034283593738', 'Jr Mod'],
  ['1584367906718875748', 'Sr Helper'],
  ['1505252058591138004', 'Helper'],
  ['1536860897509900389', 'Jr Helper'],
  ['1584368790723108946', 'Sr SD'],
  ['1536974145676513350', 'SD'],
  ['1536974351272775720', 'Jr SD'],
  ['1584368409397694555', 'Sr Builder'],
  ['1517213500655796265', 'Builder'],
  ['1536861272610709534', 'Jr Builder'],
  ['1585461267785846784', 'Media Mod'],
].map(Object.freeze));

export function getStaffNicknameRank(member) {
  if (member?.roles?.cache?.has(LOA_ROLE_ID)) return LOA;
  let highestRole = null;
  let highestRank = null;
  for (const [id, rank] of STAFF_NICKNAME_RANKS) {
    const role = member?.roles?.cache?.get(id);
    if (role && (!highestRole || role.comparePositionTo(highestRole) > 0)) {
      highestRole = role;
      highestRank = rank;
    }
  }
  return highestRank;
}

// A role higher than every managed rank is exempt, even if the member
// retains a number of lower staff roles. Compare real Discord hierarchy, not
// raw positions (multiple roles can share the same numeric position).
export function hasHigherStaffRole(member) {
  const highestManaged = STAFF_NICKNAME_RANKS
    .map(([id]) => member?.guild?.roles?.cache.get(id))
    .filter(Boolean)
    .reduce((highest, role) => !highest || role.comparePositionTo(highest) > 0 ? role : highest, null);
  const highestMemberRole = member?.roles?.highest;
  return Boolean(highestManaged && highestMemberRole &&
    highestMemberRole.comparePositionTo(highestManaged) > 0);
}

export function buildStaffNickname(rank, displayName) {
  if (!rank || !displayName) return null;
  const prefix = `${rank} | `;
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
    return guild.roles.cache.has(LOA_ROLE_ID) || STAFF_NICKNAME_RANKS.some(([id]) => guild.roles.cache.has(id));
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
      // Restore the next rank even for normally exempt members leaving LOA.
      if (rank !== LOA && !hasLoaNickname(current) && hasHigherStaffRole(current)) return 'skipped';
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
        if (member.user.bot) continue;
        // Also reconcile LOA removals that happened while the bot was offline.
        const formerLoa = hasLoaNickname(member);
        if (!formerLoa && !getStaffNicknameRank(member)) continue;
        const result = await enqueue(member, formerLoa);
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
  // If Discord's role order changes, reassess who is exempt.
  client.on('roleUpdate', (oldRole, newRole) => {
    if (oldRole.rawPosition !== newRole.rawPosition || oldRole.position !== newRole.position) {
      void scanGuild(newRole.guild);
    }
  });

  return Promise.all([...client.guilds.cache.values()].map(scanGuild));
}

export default {
  name: 'clientReady',
  once: true,
  async execute(client) {
    await registerStaffNicknameSync(client);
  },
};
