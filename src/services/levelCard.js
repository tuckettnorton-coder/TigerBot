import { createRequire } from 'node:module';
import { createCanvas, GlobalFonts, loadImage } from '@napi-rs/canvas';

const resolve = createRequire(import.meta.url).resolve;
GlobalFonts.registerFromPath(resolve('@fontsource/montserrat/files/montserrat-latin-500-normal.woff2'), 'Rank');
const teal = '#42b0af';
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const white = '#ffffff';

function panel(height) {
  const ctx = createCanvas(800, height).getContext('2d');
  ctx.fillStyle = '#23272a';
  ctx.fillRect(0, 0, 800, height);
  ctx.fillStyle = teal;
  ctx.beginPath();
  ctx.moveTo(531, 0);
  ctx.lineTo(800, 0);
  ctx.lineTo(800, height);
  ctx.lineTo(683, height);
  ctx.fill();
  return ctx;
}

function label(ctx, text, x, y, size, width, color = white) {
  ctx.fillStyle = color;
  ctx.font = size + 'px Rank, sans-serif';
  ctx.fillText(text, x, y, width);
  return Math.min(width, ctx.measureText(text).width);
}

async function avatar(member) {
  try {
    const url = member.displayAvatarURL?.({ extension: 'png', forceStatic: true, size: 256 });
    if (!url || new URL(url).origin !== 'https://cdn.discordapp.com') return;
    const response = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'error' });
    if (response.ok) return await loadImage(Buffer.from(await response.arrayBuffer()));
  } catch { /* Use the member's initial when the CDN is unavailable. */ }
}

function pill(ctx, width, color) {
  if (width <= 0) return;
  ctx.beginPath();
  ctx.roundRect(11, 150, width, 35, Math.min(16, width / 2));
  ctx.fillStyle = color;
  ctx.fill();
}

export async function rankCard(member, stats) {
  const { level, xp, needed, rank } = stats;
  const name = member.user.username || member.displayName || member.id;
  const ctx = panel(200);
  const image = await avatar(member);
  ctx.save();
  ctx.beginPath();
  ctx.arc(75, 75, 60, 0, Math.PI * 2);
  ctx.clip();
  if (image) ctx.drawImage(image, 15, 15, 120, 120);
  else {
    ctx.fillStyle = teal;
    ctx.fillRect(15, 15, 120, 120);
    ctx.textAlign = 'center';
    label(ctx, Array.from(name)[0].toUpperCase(), 75, 95, 56, 100);
  }
  ctx.restore();
  const width = label(ctx, '@' + name, 149, 65, 34, 415);
  ctx.fillStyle = teal;
  ctx.fillRect(150, 80, Math.min(420, width + 19), 3);
  const line = 'Level: ' + level + '   XP: ' + compact.format(xp) + ' / ' + compact.format(needed) + '   Rank: ' + rank;
  label(ctx, line, 150, 125, 28, 450);
  pill(ctx, 629, white);
  pill(ctx, 629 * Math.min(1, Math.max(0, xp / needed)), teal);
  return ctx.canvas.encode('png');
}

export function leaderboardCard(rows) {
  const ctx = panel(96 + 55 * rows.length);
  label(ctx, 'Leaderboard', 24, 50, 34, 470);
  for (const [index, row] of rows.entries()) {
    const y = 108 + index * 55;
    ctx.fillStyle = '#30373b';
    ctx.beginPath();
    ctx.roundRect(14, y - 34, 772, 48, 12);
    ctx.fill();
    label(ctx, '#' + (index + 1), 28, y, 23, 56, teal);
    label(ctx, '@' + row.name, 94, y, 22, 318);
    label(ctx, 'Level ' + row.level, 434, y, 21, 132);
    ctx.textAlign = 'right';
    label(ctx, row.total.toLocaleString('en-US') + ' XP', 766, y, 21, 180, teal);
    ctx.textAlign = 'left';
  }
  return ctx.canvas.encode('png');
}
