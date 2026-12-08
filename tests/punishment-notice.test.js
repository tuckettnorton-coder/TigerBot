import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPunishmentNotice, sendPunishmentNotice, withRemovalNotice } from '../src/utils/punishmentNotice.js';

const guild = { name: 'Tiger Market' };
const details = { guild, action: 'ban', reason: 'Breaking rules' };

test('punishment embeds include server, reason, duration and warning count', () => {
  for (const action of ['warn', 'timeout', 'kick', 'ban']) {
    const payload = buildPunishmentNotice({ ...details, action, durationMs: 3600000, endsAt: 1800000000000, totalCount: 2 });
    const embed = payload.embeds[0];
    assert.match(embed.description, /Tiger Market/);
    assert.match(embed.description, /Breaking rules/);
    assert.deepEqual(payload.allowedMentions, { parse: [] });
    if (action === 'timeout') {
      assert.match(embed.description, /1 hour/);
      assert.match(embed.description, /1800000000/);
    }
    if (action === 'ban') assert.match(embed.description, /Permanent/);
    if (action === 'warn') assert.match(embed.description, /Total warnings:\*\* 2/);
  }
});

test('DM failure is nonfatal', async () => {
  const user = { send: async () => { throw new Error('DMs disabled'); } };
  assert.equal(await sendPunishmentNotice(user, details), null);
  const result = await withRemovalNotice(user, details, async () => 'removed');
  assert.equal(result.result, 'removed');
  assert.equal(result.dmStatus, 'Could not deliver');
});

test('removal notice is sent before removal and finalized afterward', async () => {
  const calls = [];
  const user = { send: async payload => {
    calls.push(payload.embeds[0].title);
    return { edit: async updated => calls.push(updated.embeds[0].title) };
  } };
  const result = await withRemovalNotice(user, details, async () => calls.push('action'));
  assert.deepEqual(calls, ['Ban Notice — Pending', 'action', 'Ban Notice']);
  assert.equal(result.dmStatus, 'Delivered');
});

test('failed removal corrects the pending notice and preserves the action error', async () => {
  let updated;
  const user = { send: async () => ({ edit: async payload => { updated = payload; } }) };
  await assert.rejects(withRemovalNotice(user, details, async () => { throw new Error('Denied'); }), /Denied/);
  assert.match(updated.embeds[0].title, /Not Completed/);
});

test('a failed final DM edit does not turn successful removal into failure', async () => {
  const user = { send: async () => ({ edit: async () => { throw new Error('Denied'); } }) };
  const result = await withRemovalNotice(user, details, async () => 'removed');
  assert.equal(result.result, 'removed');
  assert.match(result.dmStatus, /final update failed/);
});

test('long reasons remain inside Discord embed description limit', () => {
  const payload = buildPunishmentNotice({ ...details, reason: 'a'.repeat(6000) });
  assert.equal(payload.embeds[0].description.length, 4096);
});
