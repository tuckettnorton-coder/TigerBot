import { isGuildAdmin } from '../../utils/guildAccess.js';
import { createHash } from 'node:crypto';
import { PermissionFlagsBits } from 'discord.js';
import { ModerationService } from './moderationService.js';
import { MODERATION_LOG_CHANNELS } from './moderationAuditLogger.js';
import { storeBanRequestAuditProof } from './moderationProof.js';

export const BAN_REQUEST_CHANNEL_ID = '1585502227722797117';
export const BAN_REQUEST_LOG_CHANNEL_ID = MODERATION_LOG_CHANNELS.ban;
export const BAN_REQUEST_REVIEW_ROLE_IDS = Object.freeze([
  '1584367528015306812',
  '1529312315504197822',
  '1536862034283593738',
]);
const SUBMIT_ROLE_IDS = [
  '1513634231480483991', // Staff Team
  '1585461267785846784', // Media Mod
  ...BAN_REQUEST_REVIEW_ROLE_IDS,
];
export const MAX_BAN_REQUEST_PROOF_BYTES = 8 * 1024 * 1024;
const SNOWFLAKE = /^\d{17,20}$/;
const POLL_MS = 30_000;
const time = ms => '<t:' + Math.floor(ms / 1000) + ':F>';
const mention = id => '<@' + id + '> (`' + id + '`)';
const nonce = (id, kind) => createHash('sha256').update('ban-request:' + id + ':' + kind).digest('hex').slice(0, 24);

export class BanRequestError extends Error {}

function hasRole(member, roleIds) {
  return roleIds.some(id => member?.roles?.cache?.has(id));
}
function isAdministrator(member, guild) {
  return isGuildAdmin(guild, member?.id, member);
}
export function canReviewBanRequest(member, guild) {
  return Boolean(member && guild && member.guild?.id === guild.id && !member.user?.bot &&
    (isAdministrator(member, guild) || hasRole(member, BAN_REQUEST_REVIEW_ROLE_IDS)));
}
export function canSubmitBanRequest(member, guild) {
  return Boolean(member && guild && member.guild?.id === guild.id && !member.user?.bot &&
    (isAdministrator(member, guild) || hasRole(member, SUBMIT_ROLE_IDS)));
}
function checkedReason(input) {
  const reason = String(input ?? '').trim();
  if (!reason || reason.length > 1024) throw new BanRequestError('Enter a reason between 1 and 1024 characters.');
  return reason;
}

export async function downloadBanRequestProof(attachment, fetchFile = fetch) {
  const invalidSize = 'Upload a proof file no larger than 8 MB.';
  if (!attachment || !Number.isSafeInteger(attachment.size) || attachment.size < 1 ||
      attachment.size > MAX_BAN_REQUEST_PROOF_BYTES) throw new BanRequestError(invalidSize);
  let url;
  try { url = new URL(attachment.url); } catch {}
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
      !['cdn.discordapp.com', 'media.discordapp.net'].includes(url.hostname) ||
      !/^\/(?:ephemeral-)?attachments\//.test(url.pathname)) {
    throw new BanRequestError('Upload proof directly using the command attachment option.');
  }
  let bytes;
  try {
    const response = await fetchFile(url.toString(), { redirect: 'error', signal: AbortSignal.timeout(20_000) });
    if (!response.ok || !response.body) throw new Error('Download failed');
    if (Number(response.headers.get('content-length')) > MAX_BAN_REQUEST_PROOF_BYTES) throw new BanRequestError(invalidSize);
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.byteLength;
      if (length > MAX_BAN_REQUEST_PROOF_BYTES) throw new BanRequestError(invalidSize);
      chunks.push(Buffer.from(chunk));
    }
    bytes = Buffer.concat(chunks);
  } catch (error) {
    if (error instanceof BanRequestError) throw error;
    throw new BanRequestError('Could not download the proof. Please upload the file again.');
  }
  if (!bytes.length) throw new BanRequestError('The attached proof file is empty.');
  // Keep the extension and prevent paths/mentions or invalid characters in the filename.
  const raw = String(attachment.name || 'evidence').split(/[\\/]/).pop();
  const safe = raw.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '').slice(-100) || 'evidence';
  return { name: 'proof-' + safe, data: bytes.toString('base64') };
}

function proofFile(proof) {
  if (!proof || typeof proof.name !== 'string' || !/^proof-[a-zA-Z0-9._-]{1,100}$/.test(proof.name) ||
      typeof proof.data !== 'string' || proof.data.length > Math.ceil(MAX_BAN_REQUEST_PROOF_BYTES / 3) * 4) {
    throw new BanRequestError('Saved proof is missing or invalid. The request cannot be processed.');
  }
  const attachment = Buffer.from(proof.data, 'base64');
  if (!attachment.length || attachment.length > MAX_BAN_REQUEST_PROOF_BYTES) throw new BanRequestError('Saved proof is invalid.');
  return { name: proof.name, attachment };
}

export function buildBanRequestPanel(request, proof) {
  const pending = request.status === 'pending';
  const approved = request.status === 'approved';
  const fields = [
    { name: 'Reported User', value: mention(request.targetId), inline: true },
    { name: 'Submitted By', value: mention(request.requesterId), inline: true },
    { name: 'Ban Reason', value: request.reason, inline: false },
    { name: 'Submitted At', value: time(request.submittedAt), inline: true },
    { name: 'Proof', value: '`' + proof.name + '`', inline: true },
  ];
  if (pending) {
    fields.push({ name: 'Status', value: 'Awaiting moderator review', inline: false });
  } else {
    fields.push({ name: approved ? 'Approved By' : 'Denied By', value: mention(request.reviewedBy), inline: true },
      { name: 'Reviewed At', value: time(request.reviewedAt), inline: true },
      { name: approved ? 'Approval Reason' : 'Denial Reason', value: request.decisionReason, inline: false },
      { name: 'Result', value: approved ? 'User permanently banned' : 'Request denied — no ban applied by this request', inline: false });
  }
  const embed = {
    title: pending ? '🟡 Pending Ban Request' : approved ? '✅ Ban Request Approved' : '❌ Ban Request Denied',
    color: pending ? 0xF1C40F : approved ? 0x57F287 : 0xED4245,
    fields,
    footer: { text: 'TigerBot • Ban Request ' + request.id },
    timestamp: new Date(pending ? request.submittedAt : request.reviewedAt).toISOString(),
  };
  if (/\.(?:png|jpe?g|gif|webp)$/i.test(proof.name)) embed.image = { url: 'attachment://' + proof.name };
  const payload = { embeds: [embed], files: [proofFile(proof)], allowedMentions: { parse: [] } };
  if (pending) {
    payload.components = [{ type: 1, components: [
      { type: 2, style: 3, label: 'Approve', custom_id: 'ban_request_review:approve:' + request.id },
      { type: 2, style: 4, label: 'Deny', custom_id: 'ban_request_review:deny:' + request.id },
    ] }];
  }
  return payload;
}

export class BanRequestService {
  constructor({ moderation = ModerationService, logger = console, now = Date.now, fetchFile = fetch } = {}) {
    this.moderation = moderation;
    this.logger = logger;
    this.now = now;
    this.fetchFile = fetchFile;
    this.locks = new Map();
    this.timer = null;
  }
  targetGuild(guild) {
    return Boolean(guild?.channels?.cache?.has(BAN_REQUEST_CHANNEL_ID));
  }
  key(guild) { return 'ban_requests_v1_' + guild.id; }
  proofKey(guild, id) { return 'ban_request_proof_v1_' + guild.id + '_' + id; }
  async readValue(guild, key) {
    const db = guild.client.db;
    return typeof db.getDurable === 'function' ? db.getDurable(key) : db.get(key);
  }
  async read(guild) {
    const state = await this.readValue(guild, this.key(guild));
    if (state == null) return { requests: {} };
    if (!state.requests || typeof state.requests !== 'object' || Array.isArray(state.requests)) {
      throw new Error('Ban request storage is malformed; refusing to reset it.');
    }
    return structuredClone(state);
  }
  async save(guild, state) {
    if (await guild.client.db.set(this.key(guild), structuredClone(state)) === false) throw new Error('Ban request storage write failed.');
  }
  lock(guild, fn) {
    const next = (this.locks.get(guild.id) || Promise.resolve()).catch(() => {}).then(fn);
    this.locks.set(guild.id, next);
    return next.finally(() => { if (this.locks.get(guild.id) === next) this.locks.delete(guild.id); });
  }
  async channel(guild, id) {
    const channel = guild.channels.cache.get(id) || await guild.channels.fetch(id).catch(() => null);
    if (!channel || channel.guildId !== guild.id || !channel.isTextBased() || typeof channel.send !== 'function') {
      throw new BanRequestError('The ban request or ban log channel is unavailable. Check TigerBot’s channel permissions.');
    }
    return channel;
  }
  async member(guild, id) {
    try { return await guild.members.fetch({ user: id, force: true }); }
    catch (error) { if (Number(error?.code) === 10007) return null; throw error; }
  }
  async currentBan(guild, id) {
    try { return await guild.bans.fetch({ user: id, force: true }); }
    catch (error) { if (Number(error?.code) === 10026) return null; throw error; }
  }
  async proof(guild, request) {
    const proof = await this.readValue(guild, this.proofKey(guild, request.id));
    proofFile(proof); // Validate bytes before any approval or publication.
    return proof;
  }
  async publishPending(guild, state, request) {
    if (request.messageId || request.status !== 'pending') return;
    const channel = await this.channel(guild, BAN_REQUEST_CHANNEL_ID);
    const proof = await this.proof(guild, request);
    const message = await channel.send({ ...buildBanRequestPanel(request, proof),
      nonce: nonce(request.id, 'pending'), enforceNonce: true });
    request.messageId = message.id;
    await this.save(guild, state);
  }
  async submit(guild, requesterId, id, targetId, reason, attachment) {
    if (!guild || !SNOWFLAKE.test(id) || !SNOWFLAKE.test(targetId)) throw new BanRequestError('Invalid ban request.');
    reason = checkedReason(reason);
    await this.channel(guild, BAN_REQUEST_CHANNEL_ID);
    const requester = await this.member(guild, requesterId);
    if (!canSubmitBanRequest(requester, guild)) throw new BanRequestError('Only Staff Team, Media Mods, moderators or administrators can submit ban requests.');
    if ([requesterId, guild.ownerId, guild.client.user.id].includes(targetId)) {
      throw new BanRequestError('You cannot request a ban for yourself, the server owner or TigerBot.');
    }
    return this.lock(guild, async () => {
      const state = await this.read(guild);
      if (state.requests[id]) throw new BanRequestError('This request has already been submitted.');
      if (Object.values(state.requests).some(r => r.targetId === targetId && ['pending', 'approving'].includes(r.status))) {
        throw new BanRequestError('That user already has a pending ban request.');
      }
      const proof = await downloadBanRequestProof(attachment, this.fetchFile);
      if (await guild.client.db.set(this.proofKey(guild, id), proof) === false) throw new Error('Proof storage write failed.');
      const request = { id, requesterId, targetId, reason, submittedAt: this.now(), status: 'pending' };
      state.requests[id] = request;
      await this.save(guild, state);
      await guild.client.teamStats?.record(guild, requesterId, 'banRequest', id, null, requester);
      try { await this.publishPending(guild, state, request); }
      catch (error) { this.logger.error('Ban request publication will retry:', error); }
      return { queued: !request.messageId };
    });
  }

  // Persist the approval intent before the irreversible action. A retry after a
  // restart checks the actual ban's request marker; it never blindly re-bans.
  matchesBan(request, ban) {
    if (typeof ban?.reason !== 'string') return false;
    const marker = /^\[TigerBot moderator:(\d{17,20})(?: proof:[a-f0-9]{32})?(?: request:(\d{17,20}))?\] /.exec(ban.reason);
    if (!marker || marker[1] !== request.reviewedBy) return false;
    return marker[2] === request.id || (!marker[2] && ban.reason.slice(marker[0].length).startsWith('[Ban request ' + request.id + '] '));
  }
  async settleApproval(guild, state, request, actionSucceeded = false) {
    if (!actionSucceeded && !this.matchesBan(request, await this.currentBan(guild, request.targetId))) {
      request.status = 'pending';
      delete request.reviewedBy;
      delete request.reviewedAt;
      delete request.decisionReason;
      await this.save(guild, state);
      return false;
    }
    // Save the confirmed outcome before accounting or delivering any logs.
    request.status = 'approved';
    await this.save(guild, state);
    return true;
  }
  async review(guild, reviewerId, requestId, messageId, decision, decisionReason) {
    if (!guild || !['approve', 'deny'].includes(decision) || !SNOWFLAKE.test(requestId)) throw new BanRequestError('Invalid ban request review.');
    decisionReason = checkedReason(decisionReason);
    return this.lock(guild, async () => {
      const reviewer = await this.member(guild, reviewerId);
      if (!canReviewBanRequest(reviewer, guild)) throw new BanRequestError('Only the authorized moderation roles or administrators may review ban requests.');
      const state = await this.read(guild);
      const request = state.requests[requestId];
      if (!request || request.status !== 'pending' || !request.messageId || request.messageId !== messageId) {
        throw new BanRequestError('This ban request is no longer pending.');
      }
      const proof = await this.proof(guild, request);
      if (decision === 'approve') {
        if ([reviewerId, guild.ownerId, guild.client.user.id].includes(request.targetId)) {
          throw new BanRequestError('You cannot approve a ban of yourself, the server owner or TigerBot.');
        }
        if (!guild.members.me?.permissions?.has(PermissionFlagsBits.BanMembers)) {
          throw new BanRequestError('TigerBot needs the Ban Members permission to approve this request.');
        }
        if (await this.currentBan(guild, request.targetId)) throw new BanRequestError('This user is already banned. Deny the request with a reason instead.');
        const targetMember = await this.member(guild, request.targetId);
        if (targetMember) this.moderation.assertModerationHierarchy(reviewer, targetMember, 'ban');
        const user = targetMember?.user || await guild.client.users.fetch(request.targetId);
        if (!isAdministrator(reviewer, guild)) await this.moderation.assertWeeklyLimit(guild.id, reviewerId, 'ban');
        Object.assign(request, { status: 'approving', reviewedBy: reviewerId, reviewedAt: this.now(), decisionReason });
        await this.save(guild, state);
        try {
          const auditRequestProofId = await storeBanRequestAuditProof(guild, {
            action: 'ban', targetId: request.targetId, moderatorId: reviewerId,
          }, proof);
          await this.moderation.banUser({ guild, user, moderator: reviewer, reason: request.reason,
            auditRequestId: request.id, auditRequestProofId });
        } catch (error) {
          this.logger.error('Ban request action failed; checking whether Discord applied it:', error);
          try {
            if (!await this.settleApproval(guild, state, request)) {
              throw new BanRequestError(error.userMessage || 'The ban failed; the request remains pending. Check permissions and role hierarchy.');
            }
          } catch (verifyError) {
            if (verifyError instanceof BanRequestError) throw verifyError;
            this.logger.error('Ban request outcome could not be verified; reconciliation will retry:', verifyError);
            return { processing: true };
          }
        }
        if (request.status === 'approving') {
          try { await this.settleApproval(guild, state, request, true); }
          catch (error) {
            this.logger.error('Ban request completion will retry:', error);
            return { processing: true };
          }
        }
      } else {
        Object.assign(request, { status: 'denied', reviewedBy: reviewerId, reviewedAt: this.now(), decisionReason });
        await this.save(guild, state);
      }
      try { await this.deliverDecision(guild, state, request); }
      catch (error) {
        this.logger.error('Ban request decision delivery will retry:', error);
        return { approved: request.status === 'approved', denied: request.status === 'denied', queued: true };
      }
      return { approved: request.status === 'approved', denied: request.status === 'denied' };
    });
  }

  async deliverDecision(guild, state, request) {
    if (!['approved', 'denied'].includes(request.status)) return;
    // Weekly accounting is idempotent per request, including restart recovery.
    if (request.status === 'approved' && !request.weeklyRecorded) {
      await this.moderation.recordWeeklyAction(guild.id, request.reviewedBy, 'ban', request.id);
      request.weeklyRecorded = true;
      await this.save(guild, state);
    }
    // Only the request channel gets a decision panel. The normal moderation
    // audit logger handles successful Discord bans and credits the reviewer.
    if (!request.reviewLogId) {
      const channel = await this.channel(guild, BAN_REQUEST_CHANNEL_ID);
      const message = await channel.send({ ...buildBanRequestPanel(request, await this.proof(guild, request)),
        nonce: nonce(request.id, 'decision'), enforceNonce: true });
      request.reviewLogId = message.id;
      await this.save(guild, state);
    }
    // Post the final decision before deleting the pending panel, so a failed
    // send cannot leave the staff channel without the request or its decision.
    if (!request.pendingDeleted && request.messageId) {
      const channel = await this.channel(guild, BAN_REQUEST_CHANNEL_ID);
      try { await channel.messages.delete(request.messageId); }
      catch (error) { if (Number(error?.code) !== 10008) throw error; }
      request.pendingDeleted = true;
      await this.save(guild, state);
    }
    // The regular audit logger holds its own independent copy of the proof.
    // Denials never create an audit proof or send anything to the ban log.
    await guild.client.db.delete(this.proofKey(guild, request.id));
    delete state.requests[request.id];
    await this.save(guild, state);
  }
  async reconcile(guild) {
    if (!this.targetGuild(guild)) return;
    return this.lock(guild, async () => {
      const state = await this.read(guild);
      for (const request of Object.values(state.requests)) {
        try {
          if (request.status === 'approving') await this.settleApproval(guild, state, request);
          if (request.status === 'pending') await this.publishPending(guild, state, request);
          else if (['approved', 'denied'].includes(request.status)) await this.deliverDecision(guild, state, request);
        } catch (error) { this.logger.error('Ban request recovery will retry:', error); }
      }
    });
  }
  start(client) {
    if (this.timer) return;
    const tick = async () => {
      try {
        for (const guild of client.guilds.cache.values()) {
          if (guild.available && this.targetGuild(guild)) await this.reconcile(guild).catch(error => this.logger.error('Ban request reconciliation failed:', error));
        }
      } finally {
        this.timer = setTimeout(tick, POLL_MS);
        this.timer.unref?.();
      }
    };
    this.timer = setTimeout(tick, 0);
    this.timer.unref?.();
  }
}

export const banRequestService = new BanRequestService();
