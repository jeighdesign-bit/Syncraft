import sharp from 'sharp';
import { colorDistance } from './edgeBackdrop.mjs';
import { locatePackedCutouts } from './packedCards.mjs';
import { BACKGROUND_DESIGN } from './review.mjs';
import { MAX_LAYER_PIXELS } from './sheetOutput.mjs';

const raw = (data, width, height) => sharp(data, { raw: { width, height, channels: 4 } });

function sheetGround(card, reference, requireSeparateGround) {
  // A verified base-color card lets us register objects by their contrast to
  // the print ground. Decline texture-heavy substrates we cannot separate.
  const data = card.data;
  const center = (Math.floor(card.height / 2) * card.width + Math.floor(card.width / 2)) * 4;
  const color = data.readUInt32LE(center);
  let filled = 0, similar = 0;
  if ((color >>> 24) < 245) return null;
  for (let p = 0; p < data.length; p += 16) {
    if (data[p + 3] < 200) continue;
    filled++;
    if (colorDistance(color, data.readUInt32LE(p)) <= 20) similar++;
  }
  if (filled < card.width * card.height * (requireSeparateGround ? .21 : .13) || similar < filled * .97) return null;
  const rgb = [0, 8, 16].map(shift => color >>> shift & 255);
  const sum = [0, 0, 0];
  let found = 0;
  for (let p = 0; p < reference.data.length; p += 4) {
    if (reference.data[p + 3] !== 255) return null;
    if (colorDistance(color, reference.data.readUInt32LE(p)) > 25) continue;
    found++;
    for (let c = 0; c < 3; c++) sum[c] += reference.data[p + c];
  }
  return found >= reference.width * reference.height * .23
    ? { rgb, tone: Buffer.from([...sum.map(n => Math.round(n / found)), 255]).readUInt32LE(), includesBase: true } : null;
}

function sourceGround(reference) {
  // VELA may omit the ground card on a design with a flat background.
  // Require a broad, coherent flat color in the source before using this path.
  const tones = new Map();
  let empty = 0, partial = 0;
  for (let p = 0; p < reference.data.length; p += 4) {
    const color = reference.data.readUInt32LE(p);
    const alpha = color >>> 24;
    if (alpha === 0) empty++;
    else if (alpha !== 255) partial++;
    if (alpha !== 255) continue;
    const key = color & 0xf0f0f0;
    const bin = tones.get(key) ?? { color, count: 0 };
    bin.count++;
    tones.set(key, bin);
  }
  if (empty || partial) return empty >= reference.width * reference.height * .08
    ? { transparent: true, rgb: null } : null;
  const dominant = [...tones.values()].sort((a, b) => b.count - a.count)[0];
  // One smooth ground can straddle several color bins after a resize.
  // Count the nearby tones as well while still rejecting mixed fields.
  const sum = [0, 0, 0];
  let found = 0;
  for (let i = 0; i < reference.data.length; i += 4) {
    if (colorDistance(dominant.color, reference.data.readUInt32LE(i)) > 25) continue;
    found++;
    for (let c = 0; c < 3; c++) sum[c] += reference.data[i + c];
  }
  if (found < reference.width * reference.height * .42) return null;
  const rgb = sum.map(n => Math.round(n / found));
  return { tone: Buffer.from([...rgb, 255]).readUInt32LE(), rgb, includesBase: false };
}

function projectCard(card, match, preview, width, height) {
  const { box } = match;
  const sx = width / preview.width * match.width / box.width;
  const sy = height / preview.height * match.height / box.height;
  const left = Math.round(match.left * width / preview.width - box.left * sx);
  const top = Math.round(match.top * height / preview.height - box.top * sy);
  const w = Math.max(1, Math.round(card.width * sx));
  const h = Math.max(1, Math.round(card.height * sy));
  return {
    left: Math.max(0, left), top: Math.max(0, top), w, h,
    region: {
      left: Math.max(0, -left), top: Math.max(0, -top),
      width: Math.min(width, left + w) - Math.max(0, left),
      height: Math.min(height, top + h) - Math.max(0, top),
    },
  };
}

export async function sourceRegisteredCutouts(source, cards, { backdrop, requireSeparateGround = false, keepPartial = false } = {}) {
  if (!cards.length) return null;
  const { width, height } = await sharp(source).metadata();
  const { data, info } = await sharp(source).resize({ width: 270, height: 270, fit: 'inside', withoutEnlargement: true })
    .toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const preview = { ...info, data };
  // A packed sheet does not guarantee reading order. Identify the color
  // sample by its content instead of assuming it is the first card.
  const samples = backdrop ? [] : cards.map((card, index) => ({
    index, ground: sheetGround(card, preview, requireSeparateGround),
  })).filter(sample => sample.ground);
  // Ambiguous samples may be real artwork with the same color as the base.
  // Keep the sheet uncommitted instead of silently discarding one of them.
  if (samples.length > 1) return null;
  const sample = samples.length === 1 ? samples[0] : null;
  const ground = sample?.ground || sourceGround(preview);
  if (!ground) return null;
  const objects = ground.includesBase ? cards.filter((_, index) => index !== sample.index) : cards;
  if (!objects.length) return null;
  const matches = locatePackedCutouts(objects.map(card => ({ ...card, group: BACKGROUND_DESIGN })), preview, ground.rgb);
  const placements = [];
  let rejected = 0;
  for (const [i, match] of matches.entries()) {
    if (match && placements.some(({ match: other }) =>
      Math.abs(other.left - match.left) < 3 && Math.abs(other.top - match.top) < 3 &&
      Math.abs(other.width - match.width) < 4 && Math.abs(other.height - match.height) < 4)) return null;
    if (!match || match.score < .82) {
      if (!keepPartial || ++rejected > 1) return null;
      continue;
    }
    const placement = projectCard(objects[i], match, preview, width, height);
    if (placement.region.width < 1 || placement.region.height < 1) return null;
    placements.push({ ...placement, match, card: objects[i] });
  }
  if (!placements.length) return null;
  // Include the resize allocation in the limit, since edge graphics can
  // extend past the artboard by a few antialiased pixels.
  if (width * height + placements.reduce((sum, p) => sum + p.w * p.h, 0) > MAX_LAYER_PIXELS) return null;

  const background = ground.transparent ? '#00000000' : {
    r: ground.tone & 255, g: ground.tone >>> 8 & 255, b: ground.tone >>> 16 & 255, alpha: 1,
  };
  const base = backdrop?.image ?? await sharp({ create: { width, height, channels: 4, background } }).png().toBuffer();
  const baseName = backdrop ? 'Background artwork' : ground.transparent ? 'Canvas' : 'Base color';
  const parts = [{ id: 0, name: baseName, group: '', left: 0, top: 0, width, height,
    ...(backdrop && { pixelSource: 'vela-sheet' }),
    originalLayout: true, visibleDesignCutouts: true, packedBackdropChecked: true, backgroundObjectsChecked: true, image: base }];
  for (const [i, { left, top, w, h, region, card }] of placements.entries()) {
    // Keep the remover's alpha and Sunburst's color. The original artwork
    // supplied only the position and scale, never pixels for a cutout.
    const pixels = await raw(card.data, card.width, card.height).resize(w, h, { fit: 'fill', kernel: 'linear' }).raw().toBuffer();
    const image = await raw(pixels, w, h).extract(region).png().toBuffer();
    const edge = Math.min(left, top, width - left - region.width, height - top - region.height) <= Math.min(width, height) * .018;
    parts.push({ id: i + 1, name: 'Layer ' + (i + 1), group: edge ? BACKGROUND_DESIGN : 'Graphics',
      pixelSource: 'vela-sheet', left, top, width: region.width, height: region.height, image });
  }
  return parts;
}
