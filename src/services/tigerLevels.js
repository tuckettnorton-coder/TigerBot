import { getUserLevelPrefix } from '../utils/database/keys.js';

export const rewards = [
  [1, '1580083020491132948'], [3, '1517558142584754317'],
  [5, '1517558214277861496'], [10, '1517558319244382320'],
  [15, '1517560917393539212'], [20, '1517561188152774666'],
  [30, '1517561240208146472']
];

const xpChannels = new Set([
  '1504946935197597878',
  '1526319312078372974',
  '1583210226184626236',
]);

const boosterRole = '1531164375472144455';
const steps = [5, 10, 20, 50, 110, 250, 425, 700, 1050, 1500];
export const cost = level => steps[level] ?? 15 * (level + 1) ** 2;
export function floorXP(level) {
  let total = 0;
  for (let i = 0; i < level; i++) total += cost(i);
  return total;
}
export function progress(total) {
  let level = 0, xp = total;
  while (xp >= cost(level)) xp -= cost(level++);
  return { level, xp, needed: cost(level), total };
}
export function words(text) {
  const tokens = text.normalize('NFKC').toLowerCase()
    .replace(/(?:https?:\/\/|www\.|discord\.gg\/)\S+|<[^>]*>|@(?:everyone|here)\b/gu, ' ')
    .split(/\s+/u).map(w => w.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter(w => [...w].length >= 3 && /\p{L}/u.test(w));
  // Limit pasted walls of text and repeated-word farming.
  return Math.min(20, new Set(tokens).size);
}
function roleLevel(member) {
  return rewards.findLast(([, id]) => member.roles.cache.has(id))?.[0] ?? 0;
}
export const configured = guild => rewards.some(([, id]) => guild?.roles.cache.has(id));

function adjust(total, action, amount) {
  const { level, needed } = progress(total);
  switch (action) {
    case 'add': return total + amount;
    case 'remove': return Math.max(0, total - amount);
    case 'level': return floorXP(amount);
    case 'xp':
      if (amount >= needed) throw new RangeError('For this level, enter 0–' + (needed - 1) + ' XP.');
      return floorXP(level) + amount;
    case 'member': return 0;
    default: return total;
  }
}

export class TigerLevels {
  constructor(db) {
    this.db = db;
    this.books = new Map();
    this.roleJobs = new Map();
    this.pendingRoles = new Map();
  }

  // One serialized write per guild, including a single batched role import.
  run(guild, fn, readOnly = false) {
    const key = 'guild:' + guild.id + ':tigerLevels:v1';
    if (!this.books.has(key)) this.books.set(key, { tail: Promise.resolve() });
    const book = this.books.get(key);
    const task = book.tail.then(async () => {
      if (!book.rows) {
        const stored = await (this.db.getDurable || this.db.get).call(this.db, key);
        if (stored == null) {
          const rows = {};
          const prefix = getUserLevelPrefix(guild.id);
          for (const oldKey of await this.db.list(prefix)) {
            if (!oldKey.startsWith(prefix)) continue;
            const old = await this.db.get(oldKey);
            if (!old) throw new Error('Cannot read previous leveling data');
            const total = Math.max(old.totalXp || 0, floorXP(old.level || 0) + (old.xp || 0));
            if (total) rows[oldKey.slice(prefix.length)] = { total };
          }
          if (await this.db.set(key, rows) === false) throw new Error('Cannot initialize levels');
          book.rows = rows;
        } else book.rows = stored;
      }
      const next = readOnly ? book.rows : { ...book.rows };
      const result = fn(next);
      if (result.changed) {
        if (await this.db.set(key, next) === false) throw new Error('Cannot save levels');
        book.rows = next;
      }
      return result.value;
    });
    book.tail = task.catch(() => {});
    return task;
  }

  async scan(guild) {
    if (!configured(guild)) return;
    // REST pagination avoids another gateway Request Guild Members (opcode 8)
    // during startup. Finish reading before writing any imported levels.
    const members = new Map();
    let after;
    for (;;) {
      const page = await guild.members.list({ limit: 1000, after });
      for (const [id, member] of page) members.set(id, member);
      if (page.size < 1000) break;
      const last = page.lastKey();
      if (!last || last === after) throw new Error('Level import pagination stalled');
      after = last;
    }
    const active = await this.run(guild, rows => {
      let changed = false;
      for (const m of members.values()) {
        if (m.user.bot) continue;
        const old = rows[m.id];
        const min = floorXP(roleLevel(m));
        if ((!min && !old) || (old?.seeded && old.total >= min)) continue;
        rows[m.id] = { ...old, total: Math.max(min, old?.total || 0), seeded: true };
        changed = true;
      }
      return { changed, value: Object.keys(rows) };
    });
    let failed = 0;
    for (const id of active) {
      const m = members.get(id);
      if (m && !m.user.bot) failed += (await this.sync(m)).length;
    }
    console.info('Level import finished for guild ' + guild.id + '. Checked ' + members.size +
      ' members. Failed role changes: ' + failed + '.');
  }

  async update(member, action = 'view', amount = 0, time = 0) {
    if (!configured(member.guild) || member.user.bot) return;
    const result = await this.run(member.guild, rows => {
      const old = rows[member.id] || { total: 0 };
      const row = { ...old };
      if (!row.seeded || action === 'join') row.total = Math.max(row.total, floorXP(roleLevel(member)));
      if (action === 'grant') {
        row.total = Math.max(row.total, floorXP(amount));
      } else if (action === 'chat') {
        if (row.last && time - row.last < 60000) return {};
        row.last = time;
        row.bonus = (row.bonus || 0) + (member.roles.cache.has(boosterRole) ? amount : 0);
        row.total += amount + Math.floor(row.bonus / 10);
        row.bonus %= 10;
      } else if (action !== 'view' && action !== 'join') {
        const previous = row.total;
        row.total = adjust(previous, action, amount);
        if (row.total < previous) row.corrected = true;
        row.bonus = 0;
      }
      row.seeded = true;
      rows[member.id] = row;
      const rank = action === 'view' ? 1 + Object.values(rows).filter(r => r.total > row.total).length : null;
      return { changed: !old.seeded || action !== 'view', value: { ...progress(row.total), rank } };
    });
    if (!result) return;
    const job = this.sync(member);
    if (action === 'view' || action === 'chat') job.catch(console.error);
    else result.failed = await job;
    return result;
  }

  // Re-read the latest saved score in order, so a slow Discord request
  // cannot undo a newer promotion or administrator correction.
  sync(member) {
    const key = member.guild.id + ':' + member.id;
    const job = (this.roleJobs.get(key) || Promise.resolve()).then(async () => {
      const row = await this.run(member.guild, rows => ({ value: rows[member.id] }), true);
      if (!row) return [];
      const { level } = progress(row.total);
      const failed = [];
      for (const [at, id] of rewards) {
        const earned = level >= at;
        if (!earned && !row.corrected) continue;
        if (member.roles.cache.has(id) === earned) continue;
        try {
          if (!member.guild.roles.cache.get(id)?.editable) throw new Error('Check role hierarchy and Manage Roles');
          // Gateway events can arrive before or after the REST response.
          const token = key + ':' + id;
          const pending = { earned };
          this.pendingRoles.set(token, pending);
          const clear = () => {
            if (this.pendingRoles.get(token) === pending) this.pendingRoles.delete(token);
          };
          try {
            await member.roles[earned ? 'add' : 'remove'](id, 'Tiger Market level ' + level);
            setTimeout(clear, 30000).unref();
          } catch (error) {
            clear();
            throw error;
          }
        } catch (err) {
          console.warn('Level role sync failed', member.id, id, err.message);
          failed.push(id);
        }
      }
      return failed;
    });
    const tail = job.catch(() => {}).finally(() => {
      if (this.roleJobs.get(key) === tail) this.roleJobs.delete(key);
    });
    this.roleJobs.set(key, tail);
    return job;
  }

  async rolesChanged(before, member) {
    if (member.user.bot || !configured(member.guild)) return;
    let external = false;
    for (const [, id] of rewards) {
      const has = member.roles.cache.has(id);
      if (before.roles.cache.has(id) === has) continue;
      const token = member.guild.id + ':' + member.id + ':' + id;
      const pending = this.pendingRoles.get(token);
      this.pendingRoles.delete(token);
      if (pending?.earned !== has) external = true;
    }
    if (!external) return;

    const previous = roleLevel(before);
    const current = roleLevel(member);
    // A lower role change must never erase progress above the highest reward.
    return this.update(member, current < previous ? 'level' : 'grant', current);
  }

  async message(m) {
    if (!xpChannels.has(m.channelId)) return;
    if (!m.member || m.author.bot || m.webhookId || m.system || !configured(m.guild)) return;
    const count = words(m.content);
    if (count) return this.update(m.member, 'chat', count, m.createdTimestamp);
  }

  top(guild) {
    return this.run(guild, rows => ({ value: Object.entries(rows)
      .filter(([, r]) => r.total > 0).sort((a,b) => b[1].total - a[1].total).slice(0,10) }), true);
  }

  install(client) {
    const start = (guild, attempt = 0) => this.scan(guild).catch(error => {
      if (!client.guilds.cache.has(guild.id)) return;
      const wait = Math.max(Math.min(300000, 30000 * 2 ** Math.min(attempt, 4)),
        Math.ceil((error.data?.retry_after || 0) * 1000) + 1000);
      console.error('Level import for ' + guild.id + ' failed. Retrying in ' +
        Math.ceil(wait / 1000) + 's.', error.message);
      setTimeout(() => {
        const current = client.guilds.cache.get(guild.id);
        if (current) start(current, attempt + 1);
      }, wait).unref();
    });
    client.once('clientReady', () => {
      for (const guild of client.guilds.cache.values()) start(guild);
    });
    client.on('guildMemberAdd', m => this.update(m, 'join').catch(console.error));
    client.on('guildMemberUpdate', (before, member) => this.rolesChanged(before, member).catch(console.error));
  }
}
