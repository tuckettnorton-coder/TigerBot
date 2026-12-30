import { historyTarget } from '../src/services/historyTarget.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { memberActions, actionPages } from '../src/services/memberActions.js';
import { openActionView, actionButton } from '../src/services/actionView.js';

function database(data) {
  return {
    get: async key => data[key],
    list: async prefix => Object.keys(data).filter(k => k.startsWith(prefix)),
  };
}

test('combines saved cases, warning status, direct actions and ticket changes without duplicates', async () => {
  const warning = { action: 'User Warned', targetUserId: '2', moderatorId: '3', caseId: 7, metadata: { warningId: 1 } };
  const db = database({
    'guild:1:warnings:2': [
      { id: 1, timestamp: 100, moderatorId: '3', reason: 'spam' },
      { id: 2, timestamp: 200, status: 'deleted', reason: 'removed' },
      { id: 3, timestamp: 300, reason: 'current' },
    ],
    'guild:1:moderation:warning-reset:v1': { cutoff: 150 },
    moderation_cases_list_1: [warning],
    moderation_case_1_7: warning,
    moderation_case_1_1: { targetUserId: '2', action: 'Member Banned', caseId: 1, createdAt: 400 },
    moderation_case_1_3: { targetUserId: '9', action: 'Other user' },
    moderation_case_9_1: { targetUserId: '2', action: 'Other guild' },
    member_audit_1_2_9: { targetUserId: '2', action: 'Member kicked', createdAt: 500 },
    ticket_lifecycle_meta_1_8: { ownerId: '2', code: '0042', createdAt: 600, openingReason: 'farm',
      changes: [{ type: 'close', at: 700, actorId: '4', reason: 'resolved' }] },
    ticket_lifecycle_meta_1_9: { ownerId: '8', openingReason: 'private' },
  });
  const rows = await memberActions(db, '1', '2');
  assert.deepEqual(rows.map(row => row.title), ['Ticket closed · #0042', 'Ticket opened · #0042',
    'Member kicked', 'Member Banned', 'Warning · Active', 'Warning · Removed', 'Warning · Before reset']);
  assert.equal(rows[1].reason, 'farm');
  assert.match(rows[6].detail, /<@3> · Case #7/);
});

test('long reasons fit Discord field and embed limits, with no missing text', () => {
  const reason = '🌱'.repeat(4000);
  const pages = actionPages([{ title: 'Warning', detail: 'Moderator', reason, at: 2000 }]);
  assert.ok(pages.length > 1);
  for (const page of pages) {
    assert.ok(page.every(f => f.value.length <= 1024));
    assert.ok(page.reduce((n, f) => n + f.name.length + f.value.length, 0) <= 5500);
  }
  assert.equal(pages.flat().map(f => f.value.split('\n')[1].replace('**Reason**  ', '')).join(''), reason);
});

test('only the opener can page or dismiss their private view', async () => {
  const i = { id: 'a', guildId: '1', user: { id: '3' } };
  const target = { id: '2', username: 'test' };
  const rows = Array.from({ length: 6 }, () => ({ title: 'Kick', detail: 'Moderator', reason: 'test' }));
  const view = openActionView(i, target, rows);
  const next = view.components[0].components[2].custom_id;
  const denied = await actionButton({ ...i, customId: next, user: target, reply: x => x });
  assert.equal(denied.flags, 64);
  const second = await actionButton({ ...i, customId: next, update: x => x });
  assert.equal(second.embeds[0].fields.length, 1);
  let closed = false;
  await actionButton({ ...i, customId: second.components[0].components.at(-1).custom_id, deferUpdate() {}, deleteReply() { closed = true; } });
  assert.ok(closed);
  assert.equal((await actionButton({ ...i, customId: next, reply: x => x })).flags, 64);
});

test('all action buttons have unique IDs even when destinations coincide', async () => {
  for (const total of [0, 1, 5, 6, 10, 11, 21]) {
    const i = { id: String(total), guildId: '1', user: { id: '2' }, update: payload => payload };
    const rows = Array.from({ length: total }, () => ({ title: 'Warning', detail: 'Moderator', reason: 'test' }));
    let view = openActionView(i, { id: '3', username: 'test' }, rows);
    const count = Math.max(1, Math.ceil(total / 5));
    for (let page = 0; page < count; page++) {
      const buttons = view.components[0].components;
      const ids = buttons.map(button => button.custom_id);
      assert.equal(new Set(ids).size, ids.length, 'Duplicate IDs on page ' + (page + 1) + '/' + count);
      assert.equal(buttons.length, count === 1 ? 1 : 5);
      const destinations = { First: 0, Previous: page - 1, Next: page + 1, Last: count - 1 };
      for (const button of buttons) {
        if (button.disabled || button.label === 'Dismiss') continue;
        const result = await actionButton({ ...i, customId: button.custom_id });
        const expected = destinations[button.label] + 1;
        assert.ok(result.embeds[0].footer.text.startsWith('Page ' + expected + '/' + count + ' '));
        if (button.label === 'Next') view = result;
      }
    }
  }
});

test('history by ID after leaving and by selection after rejoin uses the same guild records', async () => {
  const id = '123456789012345678';
  const db = database({
    ['guild:1:warnings:' + id]: [{ userId: id, timestamp: 100, reason: 'spam' }],
    moderation_case_1_5: { action: 'Member Kicked', targetUserId: id, caseId: 5, createdAt: 200 },
  });
  for (const name of ['user', 'target']) {
    const lookup = (user, raw) => historyTarget({ options: {
      getUser: key => key === name ? user : null, getString: key => key === 'user_id' ? raw : null,
    } }, name);
    const former = lookup(null, id);
    const returned = lookup({ id, username: 'newName' }, null);
    assert.equal(former.id, id);
    assert.equal(lookup(null, '<@' + id + '>').id, id);
    assert.equal(lookup(null, 'abc'), null);
    assert.equal(lookup(null, null), null);
    assert.equal(lookup(returned, id), null);
    const rows = await memberActions(db, '1', former.id);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows, await memberActions(db, '1', returned.id));
    assert.deepEqual(await memberActions(db, '2', id), []);
  }
});
