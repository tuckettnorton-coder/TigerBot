import test from 'node:test';
import assert from 'node:assert/strict';
import { startBuildingDraft, getBuildingDraft, setBuildingDraft, clearBuildingDraft } from '../src/utils/buildingDrafts.js';

test('a fresh building ticket never inherits invalid pricing, IGN, or uploads', () => {
  const first=startBuildingDraft('guild','member');
  setBuildingDraft('guild','member',first.sessionId,{isFarm:true,priceInput:'IDK',ign:'old',schematicUrl:'old',areaSize:'old'});
  const second=startBuildingDraft('guild','member');
  assert.notEqual(first.sessionId,second.sessionId);
  assert.equal(second.priceInput,undefined);
  assert.equal(second.ign,undefined);
  assert.equal(second.schematicUrl,undefined);
  assert.equal(second.areaSize,undefined);
  assert.equal(getBuildingDraft('guild','member',first.sessionId),null);
  assert.equal(setBuildingDraft('guild','member',first.sessionId,{priceInput:'IDK'}),null);
  assert.equal(clearBuildingDraft('guild','member',first.sessionId),false);
  assert.equal(getBuildingDraft('guild','member',second.sessionId),second);
});

test('canceled building sessions cannot be resumed, and other members and guilds are isolated', () => {
  const a=startBuildingDraft('guild1','member1');
  const b=startBuildingDraft('guild2','member1');
  const c=startBuildingDraft('guild1','member2');
  assert.equal(clearBuildingDraft('guild1','member1',a.sessionId),true);
  assert.equal(getBuildingDraft('guild1','member1',a.sessionId),null);
  assert.equal(setBuildingDraft('guild1','member1',a.sessionId,{priceInput:'IDK'}),null);
  assert.equal(getBuildingDraft('guild2','member1',b.sessionId),b);
  assert.equal(getBuildingDraft('guild1','member2',c.sessionId),c);
});
