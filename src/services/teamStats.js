import { BUILDER_TICKET_RANKS } from '../config/ticketTypes.js';
import { STAFF_STATS_RANKS } from '../config/staffActivity.js';
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { getTicketKey } from '../utils/database/keys.js';
import { inferTicketMetadata } from './tickets/ticketLifecycleLogger.js';

const compress = promisify(gzip);
const expand = promisify(gunzip);

export const afkChannel = '1583202572586590420';
const voicePointMs = 8 * 60 * 60 * 1000;

// Mentions, custom emoji, links and punctuation aren't words. Keep the
// normalized text only in a short-lived cache, never in the activity log.
export function chatWords(content) {
  const words = String(content || '').normalize('NFKC').toLowerCase()
    .replace(/(?:https?:\/\/|www\.|discord\.gg\/)\S+|<[^>]*>|@(?:everyone|here)\b/gu, ' ')
    .split(/\s+/u).map(word => word.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean);
  return words.length >= 2 && words.some(w => /\p{L}/u.test(w)) ? words.join(' ') : '';
}

export const roles = Object.freeze({ staff: STAFF_STATS_RANKS, builder: BUILDER_TICKET_RANKS });
export const chats = ['1504946935197597878', '1526319312078372974'];
export const teamsOf = member => Object.keys(roles).filter(team =>
  !member?.user?.bot && roles[team].some(id => member?.roles?.cache?.has(id)));
const boardFor = type => type === 'building_services' ? 'builder' : 'staff';
const shared = new Set(['message', 'absence', 'voice']);
const points = new Set(['first','rename','request','close','warn','timeout','kick','ban','banRequest',
  'give','remove','tempgive','tempremove','giveaway']);

// Replaying the journal preserves historical peaks and awards chat points on
// the actual 100th message even when a date filter cuts through a block.
export function summarize(events, team, days = 0, now = Date.now()) {
  const users = new Map();
  let since = now - days * 86400000;
  if (!days) since = 0;
  let reset = 0;
  const personalResets = new Map();
  for (const e of events) {
    if (!e.teams.includes(team)) continue;
    if (e.kind === 'reset') {
      const cleared = { score: 0, progress: 0, voiceMs: 0, net: 0, voice: 0 };
      if (e.user) {
        personalResets.set(e.user, e.at);
        const member = users.get(e.user);
        if (member) Object.assign(member, cleared, { counts: {} });
      } else {
        reset = e.at;
        personalResets.clear();
        since = Math.max(reset, since);
        for (const u of users.values()) Object.assign(u, cleared, { counts: {} });
      }
      continue;
    }
    const u = users.get(e.user) || { score: 0, progress: 0, voiceMs: 0, peak: 0, removed: 0, net: 0, counts: {}, voice: 0 };
    users.set(e.user, u);
    if (e.kind === 'voice') {
      const end = Math.min(now, e.at);
      const start = Math.max(reset, personalResets.get(e.user) || 0, e.start);
      u.voice += Math.max(0, end - Math.max(since, start));
      // Older records included AFK time. Keep them visible without retroactive awards.
      if (!e.scored) continue;
      const before = u.voiceMs;
      u.voiceMs += Math.max(0, end - start);
      const earned = Math.floor(u.voiceMs / voicePointMs);
      const inRange = earned - Math.floor((before + Math.max(0, Math.min(end, since - 1) - start)) / voicePointMs);
      u.score += earned - Math.floor(before / voicePointMs);
      u.peak = Math.max(u.peak, u.score);
      u.net += inRange;
      u.counts.voicePoints = (u.counts.voicePoints || 0) + inRange;
      continue;
    }
    let delta = Number(points.has(e.kind));
    if (e.kind === 'message') {
      u.progress = (u.progress + 1) % 100;
      delta = Number(!u.progress);
    } else if (e.kind === 'deduct') {
      delta = -e.amount;
      u.removed += e.amount;
    }
    u.score += delta;
    u.peak = Math.max(u.peak, u.score);
    if (e.at < since) continue;
    u.net += delta;
    const count = (key, n = 1) => { u.counts[key] = (u.counts[key] || 0) + n; };
    count(e.kind, e.amount);
    if (e.kind === 'message') {
      count(e.channel);
      count('chatPoints', delta);
    }
  }
  return { users, reset };
}

// The bot holds a single-instance lock. Serialize changes per guild so two
// simultaneous first replies or deductions can't both win. Seal old pages
// before advancing the head, leaving the previous head valid on a crash.
export class Journal {
  constructor(guild) {
    this.db = guild.client.db;
    this.key = 'teamstats:v1:' + guild.id;
    this.queue = Promise.resolve();
    this.live = new Map();
  }

  run(fn) {
    const task = this.queue.then(async () => {
      if (!this.events) {
        const read = key => (this.db.getDurable || this.db.get).call(this.db, key);
        const head = await read(this.key) ?? { page: 0, rows: [] };
        const events = [];
        for (let i = 0; i < head.page; i++) {
          const archived = await read(this.key + ':' + i);
          const rows = JSON.parse((await expand(Buffer.from(archived, 'base64'))).toString());
          events.push(...rows);
        }
        events.push(...head.rows);
        this.head = head;
        this.events = events;
        this.ids = new Set(events.map(e => e.id).filter(Boolean));
      }
      return fn();
    });
    this.queue = task.catch(() => {});
    return task;
  }

  async save(key, data) {
    for (let attempt = 0; ; attempt++) {
      try {
        if (await this.db.set(key, data) === false) throw new Error('Team stats storage unavailable');
        return;
      } catch (error) {
        if (attempt >= 2) throw error;
        await delay(100 * (attempt + 1));
      }
    }
  }

  async append(e) {
    if (e.id && this.ids.has(e.id)) return false;
    let { page, rows } = this.head;
    if (rows.length >= 1000) {
      // Keep the local fallback snapshot small as history accumulates.
      const archived = await compress(JSON.stringify(rows));
      await this.save(this.key + ':' + page, archived.toString('base64'));
      page++;
      rows = [];
    }
    const head = { page, rows: [...rows, e] };
    await this.save(this.key, head);
    this.head = head;
    this.events.push(e);
    if (e.id) this.ids.add(e.id);
    return true;
  }

  adjust(e) {
    return this.run(async () => {
      if (this.ids.has(e.id)) return false;
      const live = this.live.get(e.user);
      if (live) await this.checkpoint(e.user, live.teams, Date.now());
      if (e.kind === 'deduct') {
        const balance = summarize(this.events, e.teams[0]).users.get(e.user)?.score || 0;
        if (!Number.isSafeInteger(e.amount) || e.amount < 1 || e.amount > balance) return false;
      }
      return this.append({ ...e, at: Date.now() });
    });
  }

  voice(user, teams, at = Date.now()) {
    return this.run(() => this.checkpoint(user, teams, at));
  }

  async checkpoint(user, teams, at) {
    const old = this.live.get(user);
    if (old && at > old.start) {
      // Extend the last checkpoint in place to avoid a row per minute.
      const prior = this.head.rows.findLast(e => e.kind === 'reset' || (['voice', 'deduct'].includes(e.kind) && e.user === user));
      if (prior?.scored && prior.at === old.start && prior.teams.join() === old.teams.join()) {
        const next = { ...prior, at };
        const head = { ...this.head, rows: this.head.rows.map(e => e === prior ? next : e) };
        await this.save(this.key, head);
        this.events[this.events.lastIndexOf(prior)] = next;
        this.head = head;
      } else await this.append({ ...old, at });
    }
    if (teams.length) this.live.set(user, { user, teams, kind: 'voice', scored: true, start: at });
    else this.live.delete(user);
  }

  report(team, days) {
    return this.run(() => {
      const now = Date.now();
      return summarize([...this.events, ...Array.from(this.live.values(), e => ({ ...e, at: now }))], team, days, now);
    });
  }
}

export class TeamStats {
  constructor() { this.books = new Map(); this.recent = new Map(); }
  book(guild) {
    if (!this.books.has(guild.id)) this.books.set(guild.id, new Journal(guild));
    return this.books.get(guild.id);
  }
  async record(guild, user, kind, source, ticket = null, member = null) {
    if (!user || user === guild.client.user.id || !source || ticket?.ownerId === user) return;
    const at = Date.now();
    try {
      member ||= guild.members.cache.get(user) || await guild.members.fetch(user);
      const team = ticket ? boardFor(ticket.typeId) : 'staff';
      const teams = teamsOf(member).filter(t => shared.has(kind) || t === team);
      if (!teams.length) return;
      const key = kind === 'request' ? 'close' : kind;
      const id = key + ':' + source;
      const book = this.book(guild);
      await book.run(() => book.append({ user, kind, teams, id, at }));
    } catch (error) { console.error('Team stats recording failed', kind, source, error); }
  }

  async message(m) {
    if (!m.guild || m.author.bot || m.webhookId || m.system) return;
    const teams = teamsOf(m.member);
    if (!teams.length) return;
    if (chats.includes(m.channelId)) {
      const words = chatWords(m.content);
      if (!words) return;
      const now = Date.now();
      for (const [key, until] of this.recent) {
        if (until > now) break;
        this.recent.delete(key);
      }
      const key = m.guild.id + ':' + m.author.id + ':' + words;
      if (this.recent.has(key)) return;
      this.recent.set(key, now + 60000);
      const book = this.book(m.guild);
      const event = { id: m.id, at: m.createdTimestamp, teams, user: m.author.id, kind: 'message', channel: m.channelId };
      return book.run(() => book.append(event));
    }
    if (m.channel.type !== 0) return;
    const ticket = inferTicketMetadata(m.channel);
    if (ticket) return this.record(m.guild, m.author.id, 'first', m.channelId, ticket, m.member);
    // Older numbered tickets store their owner in the database, without a topic.
    if (/ticket-\d+/.test(m.channel.name)) {
      const book = this.book(m.guild);
      return book.run(async () => {
        const id = 'first:' + m.channelId;
        if (book.ids.has(id)) return;
        const legacy = await book.db.get(getTicketKey(m.guild.id, m.channelId));
        const meta = inferTicketMetadata(m.channel, null, legacy);
        if (!meta || meta.status !== 'open' || meta.ownerId === m.author.id) return;
        const team = boardFor(meta.typeId);
        if (teams.includes(team)) await book.append({ user: m.author.id, kind: 'first', teams: [team], id, at: m.createdTimestamp });
      });
    }
  }

  install(client, updateRosters = async () => {}) {
    const guard = promise => promise.catch(error => console.error('Team activity failed', error));
    const sync = (guild, user, member) => {
      const teams = teamsOf(member);
      if (teams.length || this.books.get(guild.id)?.live.has(user)) guard(this.book(guild).voice(user, teams));
    };
    client.on('messageCreate', m => guard(this.message(m)));
    client.on('voiceStateUpdate', (old, state) => {
      if (old.channelId !== state.channelId) sync(state.guild, state.id, state.channelId && state.channelId !== afkChannel && state.member);
    });
    const membershipChanged = (before, after) => {
      const member = after || before;
      const oldTeams = teamsOf(before);
      const newTeams = teamsOf(after);
      const changed = Object.keys(roles).filter(team => oldTeams.includes(team) !== newTeams.includes(team));
      const vc = after?.voice?.channelId;
      if (vc || !after || changed.length) sync(member.guild, member.id, vc && vc !== afkChannel && after);
      if (changed.length || !after) guard(updateRosters(member.guild, member.id, changed));
    };
    client.on('guildMemberUpdate', membershipChanged);
    client.on('guildMemberRemove', member => membershipChanged(member, null));
    client.on('guildMemberAdd', member => membershipChanged(null, member));
    const scan = () => {
      for (const guild of client.guilds.cache.values()) {
        const states = guild.voiceStates.cache;
        for (const state of states.values()) if (state.channelId) sync(guild, state.id, state.channelId !== afkChannel && state.member);
        for (const user of this.books.get(guild.id)?.live.keys() || []) {
          if (!states.get(user)?.channelId) sync(guild, user, null);
        }
      }
    };
    client.once('clientReady', () => {
      scan();
      this.timer = setInterval(scan, 60000);
      this.timer.unref();
    });
  }
  async stop() {
    clearInterval(this.timer);
    for (const book of this.books.values()) {
      await book.queue;
      for (const id of book.live.keys()) await book.voice(id, []);
    }
  }
}
