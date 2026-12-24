// Keep proof private and durably correlate it with one successful audit action.
import { randomUUID } from 'node:crypto';

export const MAX_PROOF_BYTES = 8 * 1024 * 1024;
const PROOF_TTL_SECONDS = 7 * 24 * 60 * 60;
const PROOF_ID = /^[a-f0-9]{32}$/;
const key = (guildId, id) => `temp:moderation_proof:${guildId}:${id}`;

export class ModerationProofError extends Error {}

function imageExtension(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'jpg';
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

export async function storeModerationProof(guild, details, attachment, fetchImage = fetch) {
  if (!attachment) return null;
  if (!['ban', 'kick'].includes(details.action)) throw new ModerationProofError('Proof is supported only for bans and kicks.');
  if (!Number.isSafeInteger(attachment.size) || attachment.size < 1 || attachment.size > MAX_PROOF_BYTES) {
    throw new ModerationProofError('Proof must be an image no larger than 8 MB.');
  }
  let url;
  try { url = new URL(attachment.url); } catch {}
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
      !['cdn.discordapp.com', 'media.discordapp.net'].includes(url.hostname) ||
      !/^\/(?:ephemeral-)?attachments\//.test(url.pathname)) {
    throw new ModerationProofError('Please upload the proof directly using the attachment option.');
  }
  let bytes;
  try {
    const response = await fetchImage(url.toString(), { redirect: 'error', signal: AbortSignal.timeout(20_000) });
    if (!response.ok || !response.body) throw new Error('Proof download failed');
    if (Number(response.headers.get('content-length')) > MAX_PROOF_BYTES) {
      throw new ModerationProofError('Proof must be an image no larger than 8 MB.');
    }
    const parts = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > MAX_PROOF_BYTES) throw new ModerationProofError('Proof must be an image no larger than 8 MB.');
      parts.push(Buffer.from(chunk));
    }
    bytes = Buffer.concat(parts);
  } catch (error) {
    if (error instanceof ModerationProofError) throw error;
    throw new ModerationProofError('Could not download the proof image. Please upload it again.');
  }
  const extension = imageExtension(bytes);
  if (!extension) throw new ModerationProofError('Proof must be a PNG, JPEG, GIF or WebP image.');

  const id = randomUUID().replaceAll('-', '');
  const stored = { action: details.action, targetId: details.targetId, moderatorId: details.moderatorId,
    name: `proof.${extension}`, data: bytes.toString('base64') };
  // Store before the Discord action so even an immediate audit event or restart can recover it.
  if (await guild.client.db.set(key(guild.id, id), stored, PROOF_TTL_SECONDS) === false) {
    throw new ModerationProofError('Could not save the proof image. No punishment has been applied; please try again.');
  }
  return id;
}

// Ban requests already store verified Discord-uploaded bytes. Copy them to the
// audit proof store before the ban so the regular audit logger can attach them
// independently of the request panel's delivery and cleanup.
export async function storeBanRequestAuditProof(guild, details, proof) {
  if (details.action !== 'ban' || !proof || !/^proof-[a-zA-Z0-9._-]{1,100}$/.test(proof.name || '') ||
      typeof proof.data !== 'string' || proof.data.length > Math.ceil(MAX_PROOF_BYTES / 3) * 4) {
    throw new ModerationProofError('The saved ban request proof is invalid.');
  }
  const attachment = Buffer.from(proof.data, 'base64');
  if (!attachment.length || attachment.length > MAX_PROOF_BYTES) throw new ModerationProofError('The saved ban request proof is invalid.');
  const extension = imageExtension(attachment);
  const id = randomUUID().replaceAll('-', '');
  const stored = { action: 'ban', targetId: details.targetId, moderatorId: details.moderatorId,
    kind: 'ban-request', name: extension ? `proof.${extension}` : proof.name, data: attachment.toString('base64') };
  if (await guild.client.db.set(key(guild.id, id), stored, PROOF_TTL_SECONDS) === false) {
    throw new ModerationProofError('Could not save the ban request proof for the regular ban log.');
  }
  return id;
}

export async function loadModerationProof(guild, id, details) {
  if (!PROOF_ID.test(id ?? '') || !['ban', 'kick'].includes(details.action)) return null;
  const db = guild.client.db;
  const stored = typeof db.getDurable === 'function' ? await db.getDurable(key(guild.id, id)) : await db.get(key(guild.id, id));
  if (!stored || stored.action !== details.action || stored.targetId !== details.targetId ||
      stored.moderatorId !== details.moderatorId ||
      typeof stored.data !== 'string' || stored.data.length > Math.ceil(MAX_PROOF_BYTES / 3) * 4) return null;
  const attachment = Buffer.from(stored.data, 'base64');
  if (!attachment.length || attachment.length > MAX_PROOF_BYTES) return null;
  const extension = imageExtension(attachment);
  if (stored.kind === 'ban-request') {
    if (details.action !== 'ban') return null;
    if (extension && stored.name === `proof.${extension}`) return { attachment, name: stored.name };
    if (!extension && /^proof-[a-zA-Z0-9._-]{1,100}$/.test(stored.name || '')) {
      return { attachment, name: stored.name, fileOnly: true };
    }
    return null;
  }
  if (!extension || stored.name !== `proof.${extension}`) return null;
  return { attachment, name: stored.name };
}

export async function deleteModerationProof(guild, id) {
  if (PROOF_ID.test(id ?? '')) await guild.client.db.delete(key(guild.id, id));
}
