import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { expiredTranscript, transcriptArchiveDirectory } from './transcriptArchive.js';
import { TRANSCRIPT_PREFIX } from './transcriptRetention.js';

function matches(record, guild, owner) {
  return record?.scope?.guildId === guild && record.scope.ownerId === owner;
}

// Existing archives predate /actions. Read metadata only, including tickets
// with no lifecycle row. Never put transcript contents in the panel cache.
export async function ticketHistory(db, guild, owner, rows, directory = transcriptArchiveDirectory()) {
  const tickets = new Map();
  for (const { ticket, at } of rows) {
    if (ticket) tickets.set(ticket.id, { ...ticket, at });
  }
  function attach(token, record) {
    const id = token.split(':')[1];
    if (!matches(record, guild, owner) || !record.fileName) return;
    const closedAt = Number(record.createdAt) || Date.parse(record.createdAt) || Number(token.split(':')[2]);
    if (!closedAt) return;
    const ticket = tickets.get(id) ?? { id, code: 'ID ' + id, service: 'Ticket', at: Number(BigInt(id) >> 22n) + 1420070400000 };
    if (ticket.token && ticket.closedAt >= closedAt) return;
    tickets.set(id, { ...ticket, closedAt, token, status: 'closed' });
  }
  const local = new Set();
  const names = await readdir(directory).catch(error => {
    if (error.code !== 'ENOENT') console.warn('Transcript directory unavailable', error.code);
    return [];
  });
  const candidates = names.filter(name => /^\d{17,20}-\d{1,16}(?:-[a-f0-9]{16})?$/.test(name));
  for (let i = 0; i < candidates.length; i += 16) {
    await Promise.all(candidates.slice(i, i + 16).map(async name => {
      try {
        const token = 'transcript:' + name.replaceAll('-', ':');
        const record = JSON.parse(await readFile(path.join(directory, name, 'metadata.json'), 'utf8'));
        if (record.token !== token) return;
        attach(token, record);
        local.add(token);
      } catch (error) {
        if (error.code !== 'ENOENT') console.warn('Unreadable transcript metadata', name);
      }
    }));
  }
  for (const key of await db.list(TRANSCRIPT_PREFIX)) {
    if (!key.startsWith(TRANSCRIPT_PREFIX)) continue;
    const token = key.slice(TRANSCRIPT_PREFIX.length);
    if (local.has(token) || !/^transcript:\d{17,20}:\d{1,16}(?::[a-f0-9]{16})?$/.test(token)) continue;
    const record = await (db.getDurable ? db.getDurable(key) : db.get(key));
    if (record?.buffer) attach(token, record);
  }
  return [...tickets.values()].sort((a, b) => b.at - a.at);
}

export function transcriptState(ticket) {
  if (expiredTranscript(ticket.token, ticket.closedAt)) return 'Expired';
  if (ticket.token) return 'Download';
  return ticket.status === 'open' && !ticket.closedAt ? 'Open' : 'Unavailable';
}

export async function sendTranscript(interaction, view, ticket, load) {
  await interaction.deferReply({ flags: 64 });
  const reply = content => interaction.editReply({ content });
  if (!ticket || transcriptState(ticket) !== 'Download') return reply('This transcript is unavailable or expired.');
  let entry;
  try {
    entry = await load(ticket.token);
    const channelId = entry?.scope?.transcriptChannelId;
    if (!matches(entry, view.guild, view.target) || !channelId || expiredTranscript(ticket.token, entry.createdAt)) {
      return reply('This transcript is unavailable or expired.');
    }
    const channel = await interaction.guild.channels.fetch(channelId);
    const member = await interaction.guild.members.fetch({ user: interaction.user.id, force: true });
    if (channel?.guildId !== view.guild || !channel.permissionsFor(member)?.has(['ViewChannel', 'ReadMessageHistory'])) {
      return reply('You need access to the transcript channel to download this file.');
    }
  } catch {
    return reply('Could not load the transcript or verify your access. Try again.');
  }
  try {
    await interaction.user.send({
      content: 'Ticket ' + ticket.code + ' · User ID ' + view.target,
      allowedMentions: { parse: [] },
      files: [{ attachment: entry.buffer, name: entry.fileName }],
    });
  } catch (error) {
    if (error.code === 40005 || error.status === 413) return reply('This file is too large for Discord DMs.');
    return reply('Could not DM you. Allow direct messages from this server and try again.');
  }
  return reply('Transcript sent to your DMs.');
}
