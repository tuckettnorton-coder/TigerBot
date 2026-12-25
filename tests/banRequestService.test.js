import test from 'node:test';
import assert from 'node:assert/strict';
import { PermissionsBitField, PermissionFlagsBits } from 'discord.js';
import {
  BanRequestService, BanRequestError, BAN_REQUEST_CHANNEL_ID, BAN_REQUEST_LOG_CHANNEL_ID,
  BAN_REQUEST_REVIEW_ROLE_IDS, canSubmitBanRequest, canReviewBanRequest,
  downloadBanRequestProof, MAX_BAN_REQUEST_PROOF_BYTES,
} from '../src/services/moderation/banRequestService.js';
import { ModerationAuditLogger, moderatorAuditReason } from '../src/services/moderation/moderationAuditLogger.js';
import { loadModerationProof } from '../src/services/moderation/moderationProof.js';
import command from '../src/commands/Moderation/banrequest.js';
import reviewButton from '../src/interactions/buttons/ban_request_review.js';
import reviewModal from '../src/interactions/modals/ban_request_decision.js';

const ids = { guild: '1475713785896370242', owner: '111111111111111111', bot: '222222222222222222',
  media: '333333333333333333', staff: '444444444444444444', moderator: '555555555555555555',
  admin: '666666666666666666', outsider: '777777777777777777',
  target: '888888888888888888', request: '999999999999999999' };
const evidence = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('test proof bytes')]);
const attachment = { name: 'screenshot.png', size: evidence.length, url: 'https://cdn.discordapp.com/attachments/123/456/screenshot.png' };
const silentLogger = { error() {}, warn() {} };
function mockFetch() { return Promise.resolve(new Response(evidence)); }
function unknown(code) { return Object.assign(new Error('Unknown'), { code }); }

function fixture() {
  let sequence = 100000000000000000n;
  const values = new Map(), people = new Map(), bans = new Map(), sent = [], removed = [];
  const channels = new Map(), actions = [], weekly = new Set(), limitChecks = [];
  const db = { get: async key => structuredClone(values.get(key) ?? null),
    getDurable: async key => structuredClone(values.get(key) ?? null),
    set: async (key, value) => { values.set(key, structuredClone(value)); return true; },
    delete: async key => values.delete(key) };
  const guild = { id: ids.guild, ownerId: ids.owner,
    client: { user: { id: ids.bot }, db, users: { fetch: async id => ({ id, tag: id }) } },
    channels: { cache: channels, fetch: async id => channels.get(id) },
    members: { me: { permissions: new PermissionsBitField(PermissionFlagsBits.BanMembers) },
      fetch: async ({ user }) => { if (!people.has(user)) throw unknown(10007); return people.get(user); } },
    bans: { fetch: async ({ user }) => { if (!bans.has(user)) throw unknown(10026); return bans.get(user); } },
  };
  function addMember(id, roles = [], permissions = 0n) {
    const member = { id, guild, user: { id, tag: id }, roles: { cache: new Map(roles.map(r => [r, { id: r }])) }, permissions: new PermissionsBitField(permissions) };
    people.set(id, member); return member;
  }
  addMember(ids.media, ['1585461267785846784']);
  addMember(ids.staff, ['1513634231480483991']);
  addMember(ids.moderator, [BAN_REQUEST_REVIEW_ROLE_IDS[0]]);
  addMember(ids.admin, [], PermissionFlagsBits.Administrator);
  addMember(ids.outsider);
  addMember(ids.target);
  addMember(ids.owner);
  for (const id of [BAN_REQUEST_CHANNEL_ID, BAN_REQUEST_LOG_CHANNEL_ID]) {
    channels.set(id, { id, guildId: guild.id, isTextBased: () => true, fail: false,
      async send(payload) {
        if (this.fail) throw new Error('Channel unavailable');
        const message = { id: String(sequence++), channelId: id, payload };
        sent.push(message); return message;
      },
      messages: { delete: async messageId => { removed.push(messageId); } } });
  }
  const moderation = {
    assertModerationHierarchy() {},
    async assertWeeklyLimit(...args) { limitChecks.push(args); },
    async recordWeeklyAction(_g, _a, _type, id) { weekly.add(id); },
    async banUser({ user, moderator, reason, auditRequestId, auditRequestProofId }) {
      actions.push({ user, moderator, reason, auditRequestId, auditRequestProofId });
      bans.set(user.id, { reason: moderatorAuditReason(moderator.id, reason, auditRequestProofId, auditRequestId) });
    },
  };
  const opts = { moderation, logger: silentLogger, fetchFile: mockFetch, now: () => 1798070400000 };
  const service = new BanRequestService(opts);
  const auditEntry = () => ({ id: '111111111111111119', action: 22, createdTimestamp: opts.now(),
    executorId: ids.bot, executor: { id: ids.bot, bot: true }, targetId: ids.target, reason: bans.get(ids.target).reason });
  const submit = () => service.submit(guild, ids.media, ids.request, ids.target, 'Severe rule violation', attachment);
  const review = (decision = 'approve', reviewer = ids.moderator, reason = 'Evidence confirmed', msgId = sent[0]?.id) =>
    service.review(guild, reviewer, ids.request, msgId, decision, reason);
  return { guild, db, values, people, bans, sent, removed, actions, weekly, limitChecks, channels,
    moderation, service, opts, addMember, submit, review, auditEntry };
}

test('slash command registers user, reason and required attachment; prefix is disabled', () => {
  const json = command.data.toJSON();
  assert.equal(json.name, 'banrequest');
  assert.deepEqual(json.options.map(x => [x.name, x.type, x.required]), [['user', 6, true], ['reason', 3, true], ['proof', 11, true]]);
  assert.equal(command.slashOnly, true);
  assert.equal(json.default_member_permissions, undefined);
});

test('submission allows staff, media, moderation roles and administrators; review only exact roles/admin/owner', () => {
  const f = fixture();
  for (const id of [ids.media, ids.staff, ids.moderator, ids.admin, ids.owner]) assert.ok(canSubmitBanRequest(f.people.get(id), f.guild));
  for (const id of [ids.media, ids.staff, ids.outsider]) assert.equal(canReviewBanRequest(f.people.get(id), f.guild), false);
  assert.equal(canSubmitBanRequest(f.people.get(ids.outsider), f.guild), false);
  for (const role of BAN_REQUEST_REVIEW_ROLE_IDS) {
    assert.ok(canReviewBanRequest(f.addMember(ids.moderator, [role]), f.guild));
  }
  assert.ok(canReviewBanRequest(f.people.get(ids.admin), f.guild));
  assert.ok(canReviewBanRequest(f.people.get(ids.owner), f.guild));
  assert.equal(canReviewBanRequest(f.addMember(ids.outsider, [], PermissionFlagsBits.ManageGuild | PermissionFlagsBits.BanMembers), f.guild), false);
});

test('media mod submits without banning: exact channel, evidence, requester, buttons, no mentions', async () => {
  const f = fixture();
  assert.deepEqual(await f.submit(), { queued: false });
  assert.equal(f.actions.length, 0);
  assert.equal(f.sent.length, 1);
  const { channelId, payload } = f.sent[0];
  assert.equal(channelId, BAN_REQUEST_CHANNEL_ID);
  assert.equal(payload.embeds[0].title, '🟡 Pending Ban Request');
  assert.match(payload.embeds[0].fields.find(x => x.name === 'Submitted By').value, new RegExp(ids.media));
  assert.deepEqual(payload.files[0].attachment, evidence);
  assert.equal(payload.components[0].components[0].custom_id, 'ban_request_review:approve:' + ids.request);
  assert.equal(payload.components[0].components[1].custom_id, 'ban_request_review:deny:' + ids.request);
  assert.deepEqual(payload.allowedMentions, { parse: [] });
  assert.equal(payload.embeds[0].image.url, 'attachment://proof-screenshot.png');
});

test('unauthorized submissions/reviews, missing reasons, forged messages and role removal are blocked', async () => {
  const f = fixture();
  await assert.rejects(() => f.service.submit(f.guild, ids.outsider, ids.request, ids.target, 'reason', attachment), /Only Staff Team/);
  await assert.rejects(() => f.service.submit(f.guild, ids.media, ids.request, ids.target, ' ', attachment), /Enter a reason/);
  await f.submit();
  await assert.rejects(() => f.review('approve', ids.media), /Only the authorized/);
  await assert.rejects(() => f.review('deny', ids.staff), /Only the authorized/);
  await assert.rejects(() => f.review('approve', ids.moderator, 'reason', '123456789012345678'), /no longer pending/);
  await assert.rejects(() => f.review('approve', ids.moderator, ' '), /Enter a reason/);
  f.people.get(ids.moderator).roles.cache.clear();
  await assert.rejects(() => f.review(), /Only the authorized/);
  assert.equal(f.actions.length, 0);
  assert.equal(f.sent.length, 1);
  assert.equal(f.removed.length, 0);
});

test('approval keeps its decision in the request channel; regular audit log credits the reviewer and contains proof', async () => {
  const f = fixture();
  await f.submit();
  const pendingId = f.sent[0].id;
  assert.deepEqual(await f.review('approve', ids.admin, 'Verified severe violation'), { approved: true, denied: false });
  assert.equal(f.actions.length, 1);
  assert.equal(f.actions[0].moderator.id, ids.admin);
  assert.equal(f.actions[0].user.id, ids.target);
  assert.equal(f.actions[0].reason, 'Severe rule violation');
  assert.equal(f.actions[0].auditRequestId, ids.request);
  assert.equal(f.weekly.size, 1);
  assert.equal(f.limitChecks.length, 0); // Admin approvals are logged but bypass the weekly cap.
  assert.deepEqual(f.removed, [pendingId]);
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[1].channelId, BAN_REQUEST_CHANNEL_ID);
  assert.ok(f.sent.every(s => s.channelId === BAN_REQUEST_CHANNEL_ID));
  for (const { payload } of f.sent.slice(1)) {
    assert.equal(payload.embeds[0].title, '✅ Ban Request Approved');
    assert.equal(payload.embeds[0].fields.find(x => x.name === 'Approval Reason').value, 'Verified severe violation');
    assert.deepEqual(payload.files[0].attachment, evidence);
    assert.equal(payload.components, undefined);
  }
  assert.equal(await f.db.get(f.service.proofKey(f.guild, ids.request)), null);
  const auditLogger = new ModerationAuditLogger(silentLogger, f.opts.now() - 1000);
  const entry = f.auditEntry();
  await auditLogger.handleEntry(entry, f.guild);
  await auditLogger.handleEntry(entry, f.guild);
  assert.equal(f.sent.length, 3);
  const log = f.sent[2];
  assert.equal(log.channelId, BAN_REQUEST_LOG_CHANNEL_ID);
  assert.equal(log.payload.embeds[0].title, 'Member banned');
  assert.match(log.payload.embeds[0].fields.find(x => x.name === 'Moderator / executor').value, new RegExp(ids.admin));
  assert.equal(log.payload.embeds[0].fields.find(x => x.name === 'Reason').value, 'Severe rule violation');
  assert.deepEqual(log.payload.files[0].attachment, evidence);
  assert.equal(log.payload.embeds[0].image.url, 'attachment://proof.png');
  await assert.rejects(() => f.review(), /no longer pending/);
  assert.equal(f.actions.length, 1);
});

test('denial records reviewer and reason only in request channel, never in the ban log', async () => {
  const f = fixture();
  await f.submit();
  assert.deepEqual(await f.review('deny', ids.moderator, 'Evidence insufficient'), { approved: false, denied: true });
  assert.equal(f.actions.length, 0);
  assert.equal(f.weekly.size, 0);
  assert.equal(f.removed.length, 1);
  assert.equal(f.sent.length, 2);
  assert.ok(f.sent.every(s => s.channelId === BAN_REQUEST_CHANNEL_ID));
  assert.ok(![...f.values.keys()].some(key => key.startsWith('temp:moderation_proof:')));
  for (const { payload } of f.sent.slice(1)) {
    assert.equal(payload.embeds[0].title, '❌ Ban Request Denied');
    assert.equal(payload.embeds[0].fields.find(x => x.name === 'Denial Reason').value, 'Evidence insufficient');
    assert.match(payload.embeds[0].fields.find(x => x.name === 'Denied By').value, new RegExp(ids.moderator));
    assert.deepEqual(payload.files[0].attachment, evidence);
  }
});

test('two simultaneous reviewers cannot ban or decide twice', async () => {
  const f = fixture();
  await f.submit();
  const results = await Promise.allSettled([f.review(), f.review('approve', ids.admin)]);
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(f.actions.length, 1);
  assert.equal(f.sent.length, 2);
});

test('proof validation refuses missing, oversized, untrusted URLs and empty downloads; files need not be images', async () => {
  for (const bad of [null, { ...attachment, size: MAX_BAN_REQUEST_PROOF_BYTES + 1 }, { ...attachment, url: 'https://example.com/proof.png' }]) {
    await assert.rejects(() => downloadBanRequestProof(bad, mockFetch), BanRequestError);
  }
  await assert.rejects(() => downloadBanRequestProof(attachment, async () => new Response('')), /empty/);
  const proof = await downloadBanRequestProof({ ...attachment, name: 'clip.mp4' }, mockFetch);
  assert.equal(proof.name, 'proof-clip.mp4');
  assert.deepEqual(Buffer.from(proof.data, 'base64'), evidence);
});

test('hierarchy and weekly limit failure do not change pending state or apply a ban', async () => {
  for (const failed of ['assertModerationHierarchy', 'assertWeeklyLimit']) {
    const f = fixture();
    await f.submit();
    f.moderation[failed] = () => { throw new Error('Blocked'); };
    await assert.rejects(() => f.review(), /Blocked/);
    assert.equal(f.actions.length, 0);
    assert.equal((await f.service.read(f.guild)).requests[ids.request].status, 'pending');
    assert.equal(f.sent.length, 1);
  }
});

test('a failed ban does not publish a false approval; pending request can be denied', async () => {
  const f = fixture();
  await f.submit();
  f.moderation.banUser = async () => { throw new Error('Missing Permissions'); };
  await assert.rejects(() => f.review(), /request remains pending/);
  assert.equal((await f.service.read(f.guild)).requests[ids.request].status, 'pending');
  assert.equal(f.sent.length, 1);
  await f.review('deny', ids.admin, 'Ban could not be applied');
  assert.equal(f.actions.length, 0);
});

test('after a successful ban but failed response, matching request marker confirms it without rebanning', async () => {
  const f = fixture();
  await f.submit();
  const original = f.moderation.banUser;
  f.moderation.banUser = async args => { await original(args); throw new Error('Response interrupted'); };
  const result = await f.review();
  assert.equal(result.approved, true);
  assert.equal(f.actions.length, 1);
  assert.equal(f.sent[1].payload.embeds[0].title, '✅ Ban Request Approved');
});

test('restart recovers an interrupted approval from Discord ban marker, never blindly reissues a ban', async () => {
  for (const applied of ['legacy', 'current', false]) {
    const f = fixture();
    await f.submit();
    const state = await f.service.read(f.guild);
    Object.assign(state.requests[ids.request], { status: 'approving', reviewedBy: ids.moderator, reviewedAt: 1798070400000, decisionReason: 'Confirmed' });
    await f.service.save(f.guild, state);
    if (applied) f.bans.set(ids.target, { reason: applied === 'legacy'
      ? '[TigerBot moderator:' + ids.moderator + '] [Ban request ' + ids.request + '] Severe rule violation'
      : moderatorAuditReason(ids.moderator, 'Severe rule violation', 'a'.repeat(32), ids.request) });
    const restarted = new BanRequestService(f.opts);
    await restarted.reconcile(f.guild);
    assert.equal(f.actions.length, 0);
    if (applied) {
      assert.equal(f.sent[1].payload.embeds[0].title, '✅ Ban Request Approved');
      assert.equal(f.sent.length, 2);
    } else {
      assert.equal((await restarted.read(f.guild)).requests[ids.request].status, 'pending');
      assert.equal(f.sent.length, 1);
    }
  }
});

test('ban log outage does not block the request decision; regular audit logger retries its independent evidence', async () => {
  const f = fixture();
  await f.submit();
  f.channels.get(BAN_REQUEST_LOG_CHANNEL_ID).fail = true;
  const result = await f.review();
  assert.deepEqual(result, { approved: true, denied: false });
  assert.equal(f.sent.length, 2);
  assert.equal(f.removed.length, 1);
  assert.equal(await f.db.get(f.service.proofKey(f.guild, ids.request)), null);
  const proofId = f.actions[0].auditRequestProofId;
  const details = { action: 'ban', targetId: ids.target, moderatorId: ids.moderator };
  assert.ok(await loadModerationProof(f.guild, proofId, details));
  const auditLogger = new ModerationAuditLogger(silentLogger, f.opts.now() - 1000);
  const entry = f.auditEntry();
  await assert.rejects(auditLogger.handleEntry(entry, f.guild), /Channel unavailable/);
  assert.equal(f.sent.length, 2);
  f.channels.get(BAN_REQUEST_LOG_CHANNEL_ID).fail = false;
  const restarted = new ModerationAuditLogger(silentLogger, f.opts.now() - 1000);
  await restarted.handleEntry(entry, f.guild);
  await restarted.handleEntry(entry, f.guild);
  assert.equal(f.sent.length, 3);
  assert.equal(f.sent[2].payload.embeds[0].title, 'Member banned');
  assert.equal(f.actions.length, 1);
  assert.equal(f.removed.length, 1);
  assert.deepEqual(f.sent[2].payload.files[0].attachment, evidence);
  assert.equal(await loadModerationProof(f.guild, proofId, details), null);
});

test('proof copy failure prevents a ban and leaves the request pending', async () => {
  const f = fixture();
  await f.submit();
  const original = f.db.set;
  f.db.set = async (key, value) => key.startsWith('temp:moderation_proof:') ? false : original(key, value);
  await assert.rejects(() => f.review(), /request remains pending/);
  assert.equal(f.actions.length, 0);
  assert.equal(f.sent.length, 1);
  assert.equal((await f.service.read(f.guild)).requests[ids.request].status, 'pending');
});

test('pending panel delivery failure preserves evidence and retries on restart', async () => {
  const f = fixture();
  f.channels.get(BAN_REQUEST_CHANNEL_ID).fail = true;
  assert.equal((await f.submit()).queued, true);
  assert.equal(f.sent.length, 0);
  f.channels.get(BAN_REQUEST_CHANNEL_ID).fail = false;
  await new BanRequestService(f.opts).reconcile(f.guild);
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.sent[0].payload.files[0].attachment, evidence);
});

test('review button opens required reason modal only for eligible reviewers; rejects wrong channels', async () => {
  const f = fixture();
  await f.submit();
  let modal, reply;
  const interaction = { guild: f.guild, channelId: BAN_REQUEST_CHANNEL_ID, member: f.people.get(ids.moderator),
    message: { id: f.sent[0].id }, showModal: async value => { modal = value.toJSON(); },
    reply: async value => { reply = value; } };
  await reviewButton.execute(interaction, null, ['approve', ids.request]);
  assert.equal(modal.custom_id, 'ban_request_decision:approve:' + ids.request + ':' + f.sent[0].id);
  assert.equal(modal.components[0].components[0].required, true);
  interaction.member = f.people.get(ids.media);
  modal = undefined;
  await reviewButton.execute(interaction, null, ['deny', ids.request]);
  assert.equal(modal, undefined);
  assert.match(reply.content, /Only the authorized/);
  interaction.member = f.people.get(ids.admin);
  interaction.channelId = 'other';
  await reviewButton.execute(interaction, null, ['approve', ids.request]);
  assert.equal(modal, undefined);
  assert.equal(reviewModal.name, 'ban_request_decision');
});
