import { colorDistance, containsInk, dominantBackdrop, smoothBackdrop } from './edgeBackdrop.mjs';
import { cleanFootprint } from './edgeFootprint.mjs';
import { BACKGROUND_DESIGN } from './review.mjs';

const offsets = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const rays = [...offsets, [-1, -1], [-1, 1], [1, -1], [1, 1]];

// Track the short connected fringe of a mask. A gap of background or a
// different object's mask stops growth, preserving unrelated dots and text.
export function refineLayerEdges(original, plate, owners, width, height, layers) {
  const active = new Map(layers.map(layer => [layer.owner, layer]));
  const backdrop = smoothBackdrop(original, owners, width, height);
  const dominant = new Map(layers.map(layer => [layer.owner, dominantBackdrop(original, plate, owners, width, height, layer)]));
  function backgroundAt(owner, x, y, plateColor, sourceColor) {
    const local = backdrop(x, y), tone = dominant.get(owner);
    if (tone >= 0 && (colorDistance(plateColor, tone) <= 26 || colorDistance(sourceColor, tone) <= 20 || containsInk(plateColor, sourceColor, tone))) {
      return local >= 0 && colorDistance(local, tone) <= 12 ? local : tone;
    }
    if (local >= 0 && (colorDistance(local, plateColor) <= 24 || colorDistance(sourceColor, plateColor) <= 12 ||
        containsInk(plateColor, sourceColor, local))) return local;
    return -1;
  }
  const queue = new Int32Array(owners.length);
  const restored = new Uint32Array(256);
  let head = 0, tail = 0;
  for (let p = 0; p < owners.length; p++) {
    if (!active.has(owners[p])) continue;
    const x = p % width;
    if ((x && !owners[p - 1]) || (x + 1 < width && !owners[p + 1]) ||
        (p >= width && !owners[p - width]) || (p + width < owners.length && !owners[p + width])) queue[tail++] = p;
  }
  const radius = Math.min(9, Math.max(4, Math.ceil(Math.max(width, height) / 280)));
  for (let distance = 1; distance <= radius && head < tail; distance++) {
    const end = tail;
    while (head < end) {
      const p = queue[head++], x = p % width, y = Math.floor(p / width), owner = owners[p];
      const layer = active.get(owner);
      const nextColor = original.readUInt32LE(p * 4);
      const neighborBase = plate.readUInt32LE(p * 4);
      for (const [dx, dy] of offsets) {
        const nx = x + dx, ny = y + dy, n = p + dx + dy * width;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height || owners[n] || original[n * 4 + 3] !== 255) continue;
        const color = original.readUInt32LE(n * 4), plateColor = plate.readUInt32LE(n * 4);
        const under = layer.fill ?? backgroundAt(owner, nx, ny, neighborBase, nextColor);
        const hasEstimate = under >= 0 && (under >>> 24) === 255;
        const cleanNeighbor = (neighborBase >>> 24) === 255 && colorDistance(nextColor, neighborBase) > 32;
        const base = hasEstimate ? under : cleanNeighbor ? neighborBase : plateColor;
        const threshold = hasEstimate && colorDistance(nextColor, base) > 24 ? 0 : hasEstimate ? 6 : 14;
        if ((base >>> 24) !== 255 || colorDistance(color, base) <= threshold) continue;
        if (!hasEstimate && !cleanNeighbor && colorDistance(color, plateColor) < 24) continue;
        // The recovered ink must either continue its neighbor's color or lie
        // on its anti-aliased transition toward the estimated background.
        if (colorDistance(color, nextColor) > 24 && edgeCoverage(color, base, nextColor, 42) === null) continue;
        owners[n] = owner; queue[tail++] = n;
        restored[owner]++;
        plate.writeUInt32LE(base, n * 4);
        const right = Math.max(layer.left + layer.width - 1, nx), bottom = Math.max(layer.top + layer.height - 1, ny);
        layer.left = Math.min(layer.left, nx); layer.top = Math.min(layer.top, ny);
        layer.width = right - layer.left + 1; layer.height = bottom - layer.top + 1;
      }
    }
  }
  const soft = new Uint8Array(owners.length);
  for (const layer of layers) {
    const tone = dominant.get(layer.owner);
    if (layer.group !== BACKGROUND_DESIGN && tone >= 0 && restored[layer.owner] >= 12 && layer.fill === null) {
      cleanFootprint(original, plate, owners, width, height, layer, tone, soft);
    }
  }
  return { backgroundAt, soft };
}

// Fit the observed opaque source pixel as foreground ink over the background.
// Reject off-color matches, e.g. a yellow line next to a blue glyph.
export function edgeCoverage(source, background, ink, tolerance = 6) {
  let length = 0, dot = 0, distance = 0;
  for (let shift = 0; shift < 24; shift += 8) {
    const base = (background >>> shift) & 255;
    const a = ((source >>> shift) & 255) - base, b = ((ink >>> shift) & 255) - base;
    dot += a * b; length += b * b; distance += a * a;
  }
  if (length < 24 ** 2 || dot <= 0 || dot > length) return null;
  const fraction = dot / length;
  return distance - dot * fraction <= tolerance ** 2 ? fraction : null;
}

export function edgeInk(original, owners, soft, width, height, x, y, owner, base) {
  const p = y * width + x, source = original.readUInt32LE(p * 4);
  if ((source >>> 24) !== 255 || (base >>> 24) !== 255) return source;
  const sameInk = n => owners[n] === owner && soft[n] !== 1;
  if ((x === 0 || sameInk(p - 1)) && (x + 1 === width || sameInk(p + 1)) &&
      (y === 0 || sameInk(p - width)) && (y + 1 === height || sameInk(p + width))) return source;
  if (source === base) return 0;
  let coverage = 1;
  for (const [dx, dy] of rays) {
    for (let step = 1; step <= 3; step++) {
      const nx = x + dx * step, ny = y + dy * step, n = ny * width + nx;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height || !sameInk(n)) break;
      const ink = original.readUInt32LE(n * 4);
      if ((ink >>> 24) !== 255) continue;
      const alpha = edgeCoverage(source, base, ink);
      if (alpha !== null) coverage = Math.min(coverage, alpha);
    }
  }
  return unmatteInk(source, base, coverage);
}

export function unmatteInk(source, base, coverage) {
  if (coverage >= .995) return source;

  // Bound alpha so inverse compositing fits in RGB8. Rounding each recovered
  // channel then recompositing returns the exact source pixel in the PSD.
  for (let shift = 0; shift < 24; shift += 8) {
    const bg = (base >>> shift) & 255, delta = ((source >>> shift) & 255) - bg;
    if (delta > 0) coverage = Math.max(coverage, delta / (255 - bg));
    if (delta < 0) coverage = Math.max(coverage, -delta / bg);
  }
  const alpha = Math.min(255, Math.max(1, Math.ceil(coverage * 255)));
  let color = alpha << 24;
  for (let shift = 0; shift < 24; shift += 8) {
    const bg = (base >>> shift) & 255, delta = ((source >>> shift) & 255) - bg;
    color |= Math.round(bg + delta * 255 / alpha) << shift;
  }
  return color >>> 0;
}
