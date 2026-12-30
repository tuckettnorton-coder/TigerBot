import { actionPages } from './memberActions.js';

// Keep each private view stable while the moderator pages through it.
const views = new Map();
export function openActionView(interaction, user, rows) {
  const id = interaction.id;
  const view = {
    id, owner: interaction.user.id, guild: interaction.guildId, target: user.id,
    username: user.username, total: rows.length, pages: actionPages(rows),
  };
  if (views.size >= 100) views.delete(views.keys().next().value);
  views.set(id, view);
  setTimeout(() => views.delete(id), 10 * 60_000).unref();
  return render(view, 0);
}

function render(view, page) {
  const count = view.pages.length;
  // Discord requires unique IDs even when two controls go to the same page.
  const button = (label, index, disabled = false) => ({
    type: 2, style: 2, label, disabled,
    custom_id: ['member_actions', view.id, index, label.toLowerCase()].join(':'),
  });
  const buttons = count > 1 ? [
    button('First', 0, page === 0), button('Previous', page - 1, page === 0),
    button('Next', page + 1, page === count - 1), button('Last', count - 1, page === count - 1),
  ] : [];
  buttons.push(button('Dismiss', 'close'));
  return {
    allowedMentions: { parse: [] },
    embeds: [{
      color: 0xffbf35, title: 'Action history · ' + view.username,
      description: '<@' + view.target + '> · ' + view.target + '\n' +
        (view.total ? '**' + view.total + '** recorded actions · Newest first' : 'No recorded actions for this user.'),
      fields: view.pages[page],
      footer: { text: 'Page ' + (page + 1) + '/' + count + ' · Private view · Controls expire after 10 minutes' },
    }],
    components: [{ type: 1, components: buttons }],
  };
}

export async function actionButton(interaction) {
  const [, id, action] = interaction.customId.split(':');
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
  const page = Number(action);
  if (Number.isInteger(page) && view.pages[page]) return interaction.update(render(view, page));
}
