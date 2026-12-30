import test from 'node:test';
import assert from 'node:assert/strict';
import { handleMarketingFilter } from '../src/events/messageCreate.js';

function fixture(content, channelId = '1504946935197597878', roles = []) {
  let deleted = false;
  const notices = [];
  const message = {
    content, channelId, channel: { send: async payload => { notices.push(payload); return { delete: async () => {} }; } },
    guild: { id: 'guild' },
    member: { roles: { cache: { some: predicate => roles.some(id => predicate({ id })) } } },
    author: { id: 'author', tag: 'author' },
    delete: async () => { deleted = true; },
  };
  return { message, notices, deleted: () => deleted };
}

test('paused advertising keywords pass for regular members in both filtered channels', async () => {
  for (const channel of ['1504946935197597878', '1526319312078372974']) {
    for (const content of ['buy', 'sell', 'selling', 'buying', 'trade', 'spawner', 'DM me', 'giveaway']) {
      const f = fixture(content, channel);
      assert.equal(await handleMarketingFilter(f.message), false);
      assert.equal(f.deleted(), false);
      assert.equal(f.notices.length, 0);
    }
  }
});

test('advertising words do not bypass mention restrictions or issue a formal warning', async () => {
  const f = fixture('sell @everyone', '1504946935197597878');
  f.message.channel.parentId = '1504946794730361045';
  assert.equal(await handleMarketingFilter(f.message), true);
  assert.equal(f.deleted(), true);
  assert.equal(f.notices.length, 1);
  assert.match(f.notices[0].content, /Your message has been deleted/);
  assert.doesNotMatch(f.notices[0].content, /received a warning/);
});

test('Normal messages and exempt roles still bypass marketing filter', async () => {
  for (const f of [fixture('hello'), fixture('giveaway', '1504946935197597878', ['1513634231480483991']), fixture('giveaway', 'other')]) {
    assert.equal(await handleMarketingFilter(f.message), false);
    assert.equal(f.deleted(), false);
    assert.equal(f.notices.length, 0);
  }
});


test('new no-links channel enforces the existing link filter and exemptions', async () => {
  const blocked = fixture('selling https://example.com', '1584755895181648064');
  assert.equal(await handleMarketingFilter(blocked.message), true);
  assert.equal(blocked.deleted(), true);
  assert.match(blocked.notices[0].content, /links are not allowed here/);
  const allowed = fixture('https://example.com', '1584755895181648064', ['1513634231480483991']);
  assert.equal(await handleMarketingFilter(allowed.message), false);
});

test('all requested trusted roles match the reference role across the remaining filters', async () => {
  const trustedRoles = [
    '1529641819040645341',
    '1572739717349380106',
    '1572736966326231101',
    '1569210146679427112',
    '1584402962455724052',
    '1571059236790599740',
    '1571057203388092566',
    '1585461267785846784',
  ];
  const cases = [
    ['buy @here', '1504946794730361045'],
    ['https://example.com', '1584755895181648064'],
    ['a'.repeat(15), '1504946794730361045'],
    ['@everyone', '1504946794730361045'],
    ['ab'.repeat(176), '1504946794730361045'],
  ];
  for (const [content, channelId] of cases) {
    const blocked = fixture(content, channelId);
    assert.equal(await handleMarketingFilter(blocked.message), true);
    assert.equal(blocked.deleted(), true);
    for (const roleId of trustedRoles) {
      const f = fixture(content, channelId, [roleId]);
      assert.equal(await handleMarketingFilter(f.message), false, roleId);
      assert.equal(f.deleted(), false);
      assert.equal(f.notices.length, 0);
    }
  }
});
