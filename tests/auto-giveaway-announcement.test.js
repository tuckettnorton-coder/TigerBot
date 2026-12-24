import test from 'node:test';
import assert from 'node:assert/strict';
import { createGiveawayWinnerAnnouncement, createGiveawayButtons } from '../src/services/giveawayService.js';
import { openAutoClaimWindow } from '../src/services/autoGiveawayClaims.js';

test('automatic winner announcement carries one green button per winner linked to the original giveaway', () => {
  const g = { autoGiveawayId: 'auto-1', messageId: '123', winnerIds: ['456', '789'], prize: '100M', ended: true };
  openAutoClaimWindow(g, 1700000000000);
  const announcement = createGiveawayWinnerAnnouncement(g);
  assert.match(announcement.content, /Congratulations/);
  assert.match(announcement.content, /<@456>.*<@789>/);
  const buttons = announcement.components.flatMap(row => row.toJSON().components);
  assert.deepEqual(buttons.map(button => button.custom_id), [
    'auto_giveaway_claim:123:456:1700000000000',
    'auto_giveaway_claim:123:789:1700000000000',
  ]);
  assert.ok(buttons.every(button => button.style === 3));
  assert.deepEqual(createGiveawayButtons(true).toJSON().components.map(button => button.custom_id), ['giveaway_view']);
});

test('manual or winnerless announcements have no claim buttons', () => {
  assert.equal(createGiveawayWinnerAnnouncement({ winnerIds: ['456'], prize: '100M' }).components, undefined);
  const g = { autoGiveawayId: 'auto-1', winnerIds: [], messageId: '123' };
  openAutoClaimWindow(g);
  assert.equal(createGiveawayWinnerAnnouncement(g).components, undefined);
});

test('one auto winner gets only the congratulations line and the claim button', () => {
  const g = { autoGiveawayId: 'auto-1', messageId: '123', winnerIds: ['456'], prize: '15m', ended: true };
  openAutoClaimWindow(g);
  const announcement = createGiveawayWinnerAnnouncement(g);
  assert.equal(announcement.content, 'Congratulations **<@456>**! You won the **15m**!');
  assert.deepEqual(announcement.components.flatMap(row => row.toJSON().components.map(b => b.label)), ['Claim Giveaway']);
});
