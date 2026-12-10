import test from 'node:test';
import assert from 'node:assert/strict';
import { AUTO_CLAIM_DURATION_MS, openAutoClaimWindow, autoClaimRound, autoClaimDeadline, autoClaimError } from '../src/services/autoGiveawayClaims.js';

const start = 1700000000000;
const make = () => ({ autoGiveawayId: 'auto-1', ended: true, winnerIds: ['a', 'b'] });
test('automatic winners can claim only their own buttons until exactly 24 hours', () => {
  const g = make();
  openAutoClaimWindow(g, start);
  assert.equal(autoClaimDeadline(g), start + AUTO_CLAIM_DURATION_MS);
  assert.equal(autoClaimError(g, 'a', 'a', start, start), null);
  assert.equal(autoClaimError(g, 'b', 'b', start, autoClaimDeadline(g) - 1), null);
  assert.match(autoClaimError(g, 'b', 'a', start, start), /Only the winner/);
  assert.match(autoClaimError(g, 'c', 'c', start, start), /no longer valid/);
  assert.match(autoClaimError(g, 'a', 'a', start, autoClaimDeadline(g)), /24 hours/);
});
test('already claimed tickets persist across serialization and rerolls', () => {
  const g = make();
  openAutoClaimWindow(g, start);
  g.autoClaimTickets = { a: 'ticket-1' };
  const saved = JSON.parse(JSON.stringify(g));
  assert.match(autoClaimError(saved, 'a', 'a', start, start), /already claimed/);
  openAutoClaimWindow(saved, start + 1000);
  assert.match(autoClaimError(saved, 'b', 'b', start, start + 1000), /no longer valid/);
  assert.equal(autoClaimError(saved, 'b', 'b', start + 1000, start + 1000), null);
  assert.match(autoClaimError(saved, 'a', 'a', start + 1000, start + 1000), /already claimed/);
});
test('manual and unfinished giveaways cannot use automatic claims', () => {
  const manual = { ended: true, winnerIds: ['a'] };
  openAutoClaimWindow(manual, start);
  assert.equal(autoClaimRound(manual), null);
  assert.match(autoClaimError(manual, 'a', 'a', start, start), /no longer available/);
  const g = make();
  g.ended = false;
  openAutoClaimWindow(g, start);
  assert.match(autoClaimError(g, 'a', 'a', start, start), /no longer available/);
});
