import { actionPages } from './memberActions.js';
import { ticketHistory, transcriptState, sendTranscript } from './actionTranscripts.js';

const views = new Map();
const sections = { all: 'All activity', mod: 'Moderation', tickets: 'Tickets' };

export function openActionView(interaction, user, rows) {
  const id = interaction.id;
  const view = {
    id, owner: interaction.user.id, guild: interaction.guildId, target: user.id,
    username: user.username, rows,
    all: actionPages(rows), mod: actionPages(rows.filter(row => !row.ticket && !row.ticketChange)),
  };
  if (views.size >= 100) views.delete(views.keys().next().value);
  views.set(id, view);
  setTimeout(() => views.delete(id), 10 * 60_000).unref();
  return render(view, 'all', 0);
}

function render(view, section, page) {
  const tickets = section === 'tickets';
  const count = tickets ? Math.max(1, Math.ceil(view.tickets.length / 5)) : view[section].length;
  const button = (label, destination, disabled = false, style = 2) => ({
    type: 2, style, label, disabled,
    custom_id: ['member_actions', view.id, destination].join(':'),
  });
  const nav = (label, index, disabled) => button(label, section + ':' + index + ':' + label, disabled);
  const buttons = count > 1 ? [
    nav('First', 0, page === 0), nav('Previous', page - 1, page === 0),
    nav('Next', page + 1, page === count - 1), nav('Last', count - 1, page === count - 1),
  ] : [];
  buttons.push(button('Dismiss', 'close'));
  const tabs = Object.entries(sections).map(([key, label]) =>
    button(label, key + ':0:tab', section === key, section === key ? 1 : 2));
  const components = [{ type: 1, components: buttons }, { type: 1, components: tabs }];
  let fields = view[section][page];
  let hint = 'Newest first';
  if (tickets) {
    const items = view.tickets.slice(page * 5, page * 5 + 5);
    const downloads = [];
    fields = items.map((ticket, i) => {
      const state = transcriptState(ticket);
      const index = page * 5 + i;
      if (state === 'Download') downloads.push(button('Download ' + (index + 1), 'dm:' + index, false, 3));
      return {
        name: (index + 1) + '. ' + ticket.code + ' · ' + String(ticket.service).slice(0, 140),
        value: (ticket.at ? 'Opened <t:' + Math.floor(ticket.at / 1000) + ':d>' : 'Opening date unknown') +
          ' · ' + (state === 'Download' ? 'Ready' : state === 'Open' ? 'Open · Available after closing' : state),
      };
    });
    if (downloads.length) components.push({ type: 1, components: downloads });
    hint = 'Choose the matching number to get a DM. Transcripts expire 90 days after closing.';
  }
  if (!fields.length) hint = 'No ' + (tickets ? 'tickets' : section === 'mod' ? 'moderation actions' : 'actions') + ' recorded.';
  return {
    allowedMentions: { parse: [] },
    embeds: [{
      color: 0xffbf35, title: sections[section] + ' · ' + view.username,
      description: '<@' + view.target + '> · ' + view.target + '\n' + hint,
      fields,
      footer: { text: 'Page ' + (page + 1) + '/' + count + ' · Private view · Controls expire after 10 minutes' },
    }],
    components,
  };
}

export async function actionButton(interaction) {
  const [, id, action, rawPage] = interaction.customId.split(':');
  const view = views.get(id);
  if (!view || view.owner !== interaction.user.id || view.guild !== interaction.guildId) {
    return interaction.reply({ flags: 64, content: 'This view expired or belongs to another user. Run /actions to open your own.' });
  }
  if (action === 'close') {
    await interaction.deferUpdate();
    await interaction.deleteReply();
    views.delete(id);
    return;
  }
  const page = Number(rawPage);
  if (!Number.isSafeInteger(page) || page < 0) return;
  if (action === 'dm') {
    return sendTranscript(interaction, view, view.tickets?.[page],
      async token => (await import('./transcriptStore.js')).getTranscript(token));
  }
  if (action === 'tickets') {
    await interaction.deferUpdate();
    try {
      view.tickets ??= await ticketHistory(interaction.client.db, view.guild, view.target, view.rows);
    } catch {
      return interaction.followUp({ flags: 64, content: 'Could not load ticket history. Try again.' });
    }
    return interaction.editReply(render(view, action, page));
  }
  if ((action === 'all' || action === 'mod') && view[action][page]) return interaction.update(render(view, action, page));
}
