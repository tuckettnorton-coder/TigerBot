import { deflateSync } from 'node:zlib';

const COLORS = Object.freeze({
  gold: [255, 191, 0, 255],
  red: [237, 66, 69, 255],
  track: [62, 64, 70, 255],
});
const EDGES = ['left', 'middle', 'right'];
const BAR_SIZE = 10;

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(kind, data) {
  const type = Buffer.from(kind);
  const size = Buffer.alloc(4);
  const crc = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(Buffer.concat([type, data])));
  return Buffer.concat([size, type, data, crc]);
}

// Tiny, original horizontal bar graphics for application-owned emoji slots.
// The caps are rounded and the middle stretches edge-to-edge.
export function makeSponsorSegment(color, edge) {
  const rgba = COLORS[color];
  if (!rgba || !EDGES.includes(edge)) throw new Error('Invalid sponsor progress segment');
  const size = 64, radius = 11, top = 21, bottom = 42;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; header[9] = 6; // RGBA
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = top; y <= bottom; y++) {
    for (let x = 0; x < size; x++) {
      const nearCap = edge === 'left' && x < radius || edge === 'right' && x >= size - radius;
      if (nearCap) {
        const cx = edge === 'left' ? radius : size - 1 - radius;
        const cy = (top + bottom) / 2;
        if ((x - cx) ** 2 + (y - cy) ** 2 > radius ** 2) continue;
      }
      const offset = y * (size * 4 + 1) + 1 + x * 4;
      for (let i = 0; i < 4; i++) rows[offset + i] = rgba[i];
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(rows)), pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export async function prepareSponsorProgressEmojis(client, logger = console) {
  const manager = client?.application?.emojis;
  if (!manager || typeof manager.fetch !== 'function' || typeof manager.create !== 'function') return null;
  try {
    const existing = await manager.fetch();
    const byName = new Map([...existing.values()].map(emoji => [emoji.name, emoji]));
    const result = {};
    for (const color of Object.keys(COLORS)) {
      for (const edge of EDGES) {
        const name = `tm_sp_${color}_${edge}_v1`;
        let emoji = byName.get(name);
        if (!emoji) {
          emoji = await manager.create({ name, attachment: makeSponsorSegment(color, edge) });
        }
        result[`${color}_${edge}`] = `<:${emoji.name}:${emoji.id}>`;
      }
    }
    return result;
  } catch (error) {
    logger.warn?.('Sponsor progress emojis unavailable; using fallback bar:', error?.message);
    return null;
  }
}

export function renderSponsorProgressBar(progress, added, emojis = null) {
  const count = Math.max(0, Math.min(BAR_SIZE, Math.round(progress * BAR_SIZE / 100)));
  const color = added ? 'gold' : 'red';
  const segments = [];
  for (let i = 0; i < BAR_SIZE; i++) {
    const edge = i === 0 ? 'left' : i === BAR_SIZE - 1 ? 'right' : 'middle';
    const filled = i < count;
    const key = `${filled ? color : 'track'}_${edge}`;
    segments.push(emojis?.[key] || (filled ? (added ? '🟨' : '🟥') : '⬛'));
  }
  return segments.join('');
}
