const PREFIX = 'ticket_reminders:';
const FIRST = 2 * 60 * 60 * 1000;
const IDLE = 72 * 60 * 60 * 1000;
const TEXT = "Hey, your ticket seems inactive. Come back! I've pinged the ticket staff again.";
const tickets = new Map();
let restored = false;
let running = false;

function payload(ticket) {
  const { owner, roles, users } = ticket;
  const mentions = [...roles.map(id => `<@&${id}>`), ...users.map(id => `<@${id}>`)];
  return {
    content: [`<@${owner}>`, TEXT, ...mentions].join(' '),
    allowedMentions: { parse: [], users: [owner, ...users], roles },
  };
}

async function save(db, ticket) {
  tickets.set(ticket.id, ticket);
  if (!await db.set(PREFIX + ticket.id, ticket, null)) throw new Error('Ticket reminder write failed');
}

export async function startTicketReminder(channel, owner, welcome, supportUsers) {
  // Capture only recipients actually mentioned, excluding access-only staff.
  const roles = [...new Set(Array.from(welcome.matchAll(/<@&(\d+)>/g), m => m[1]))];
  const users = [...new Set(Array.from(welcome.matchAll(/<@!?(\d+)>/g), m => m[1]))]
    .filter(id => id !== owner && supportUsers.includes(id));
  await save(channel.client.db, {
    id: channel.id, owner, roles, users, cursor: channel.id,
    answered: false, due: channel.createdTimestamp + FIRST,
  });
}

// Fetch only new history at the deadline, including messages sent during outages.
// "after" returns the next page. Apply it oldest first, including our own
// reminders in case a restart interrupted the write immediately after a send.
async function check(client, saved) {
  const channel = await client.channels.fetch(saved.id);
  if (!channel) return;
  const ticket = { ...saved };
  const message = payload(ticket);
  const initialLast = channel.lastMessageId;
  for (;;) {
    const page = await channel.messages.fetch({ after: ticket.cursor, limit: 100, cache: false });
    const ordered = [...page.values()].sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : 1);
    for (const item of ordered) {
      ticket.cursor = item.id;
      if (item.author.id === client.user.id && item.content === message.content) {
        if (item.id !== ticket.sentId) ticket.due = null;
      } else if (!item.author.bot && !item.webhookId && !item.system) {
        if (item.author.id !== ticket.owner) ticket.answered = true;
        if (ticket.answered) ticket.due = item.createdTimestamp + IDLE;
      }
    }
    if (page.size < 100) break;
  }
  if (ticket.due && ticket.due <= Date.now()) {
    // A reply may have arrived while paging through the channel.
    if (channel.lastMessageId !== initialLast) return;
    const sent = await channel.send(message);
    ticket.due = null;
    // Leave the cursor before the send to catch any simultaneous reply.
    ticket.sentId = sent.id;
  }
  if (ticket.cursor !== saved.cursor || ticket.sentId !== saved.sentId) await save(client.db, ticket);
}

export async function processTicketReminders(client) {
  if (running || !client.isReady()) return;
  running = true;
  try {
    if (!restored) {
      for (const key of await client.db.list(PREFIX)) {
        const ticket = await client.db.get(key, null);
        if (ticket?.id && !tickets.has(ticket.id)) tickets.set(ticket.id, ticket);
      }
      restored = true;
    }
    for (const ticket of tickets.values()) {
      const channel = client.channels.cache.get(ticket.id);
      if (channel && (ticket.due ? ticket.due > Date.now() : channel.lastMessageId === ticket.cursor)) continue;
      try {
        await check(client, ticket);
      } catch (error) {
        if (error.code === 10003) {
          await client.db.delete(PREFIX + ticket.id);
          tickets.delete(ticket.id);
        } else {
          console.warn('Ticket reminder check failed', ticket.id, error);
        }
      }
    }
  } finally {
    running = false;
  }
}
