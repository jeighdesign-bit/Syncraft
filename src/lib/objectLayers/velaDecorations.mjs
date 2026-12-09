import sharp from 'sharp';
import { flatDecorations } from './flatPatterns.mjs';
import { estimateBackdrop } from './raster.mjs';
import { MAX_VELA_OBJECTS } from './review.mjs';

function distance(pixel, i, rgb) {
  return Math.max(Math.abs(pixel[i] - rgb[0]), Math.abs(pixel[i + 1] - rgb[1]), Math.abs(pixel[i + 2] - rgb[2]));
}

function separateAreas(a, b, gap) {
  return a.right + gap < b.left || b.right + gap < a.left || a.bottom + gap < b.top || b.bottom + gap < a.top;
}

function colorDifference(a, b, i) {
  return Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
}

// A thin colored rim can fall between the native artwork and a downsampled
// motif boundary. Attach only small isolated islands with nearby supporting
// ink, rather than chasing every mark on an otherwise uniform ground.
function attachStrayInk(original, owners, fill, width, height, scratch) {
  let outliers = 0;
  for (let p = 0; p < owners.length; p++) {
    scratch[p] = !owners[p] && original[p * 4 + 3] === 255 && colorDifference(original, fill, p * 4) > 24 ? 1 : 0;
    outliers += scratch[p];
  }
  if (!outliers || outliers > Math.min(120000, Math.max(128, owners.length * .015))) return;
  const queue = new Uint32Array(outliers);
  const limit = Math.min(160, Math.max(12, Math.round(owners.length * .00006)));
  const radius = Math.min(14, Math.max(4, Math.ceil(Math.min(width, height) * .014)));
  for (let start = 0; start < scratch.length; start++) {
    if (!scratch[start]) continue;
    scratch[start] = 0;
    queue[0] = start;
    let size = 1;
    for (let head = 0; head < size; head++) {
      const p = queue[head], x = p % width;
      for (const n of [x ? p - 1 : -1, x + 1 < width ? p + 1 : -1, p - width, p + width]) {
        if (n >= 0 && n < scratch.length && scratch[n]) { scratch[n] = 0; queue[size++] = n; }
      }
    }
    if (size > limit) continue;
    let best = Infinity, owner = 0;
    for (let h = 0; h < size; h += Math.max(1, Math.floor(size / 6))) {
      const p = queue[h], i = p * 4, x = p % width, y = Math.floor(p / width);
      for (let ny = Math.max(0,y-radius); ny <= Math.min(height-1,y+radius); ny++) {
        for (let nx = Math.max(0,x-radius); nx <= Math.min(width-1,x+radius); nx++) {
          const n = ny * width + nx;
          if (!owners[n]) continue;
          const j = n * 4, d = Math.max(Math.abs(original[i]-original[j]),
            Math.abs(original[i+1]-original[j+1]), Math.abs(original[i+2]-original[j+2]));
          const position = (nx-x)**2 + (ny-y)**2;
          if (position > 9 && d > 36) continue;
          const score = position + d / 6;
          if (score < best) { best = score; owner = owners[n]; }
        }
      }
    }
    if (owner) for (let i = 0; i < size; i++) owners[queue[i]] = owner;
  }
}

function extendSweepTones(original, plate, owners, fill, sweeps, width, height) {
  const queue = new Uint32Array(owners.length);
  let end = 0;
  for (let p = 0; p < owners.length; p++) if (sweeps.has(owners[p])) queue[end++] = p;
  const maxDistance = Math.min(96, Math.ceil(Math.min(width, height) * .12));
  let start = 0;
  for (let step = 0; step < maxDistance && start < end; step++) {
    const stop = end;
    while (start < stop) {
      const p = queue[start++], i = p * 4, x = p % width;
      for (const n of [x ? p - 1 : -1, x + 1 < width ? p + 1 : -1, p - width, p + width]) {
        if (n < 0 || n >= owners.length || owners[n]) continue;
        const j = n * 4;
        if (original[j + 3] !== 255 || colorDifference(original, fill, j) < 7) continue;
        if (Math.max(Math.abs(original[i] - original[j]), Math.abs(original[i + 1] - original[j + 1]),
          Math.abs(original[i + 2] - original[j + 2])) > 10) continue;
        owners[n] = owners[p];
        plate.writeUInt32LE(fill.readUInt32LE(j), j);
        queue[end++] = n;
      }
    }
  }
}

// Repeated dots stay one motif. A multi-color VELA instance is only divided
// when two recognized decorations occupy clearly separated areas of the canvas.
export async function recoverDesignMotifs(source, original, plate, owners, width, height, designSlots, graphicSlots = []) {
  const names = new Map();
  const used = new Set(owners);
  used.delete(0);
  const hadRegisteredObjects = used.size > 0;
  const flat = await flatDecorations(source);
  if (!flat) return names;
  const design = new Set(designSlots);
  const available = designSlots.filter(id => !used.has(id));
  const { width: w, height: h, labels, baseColor } = flat;
  const counts = flat.motifs.map(() => ({ size: 0, foreground: 0, supported: 0, byOwner: new Map(),
    x: 0, y: 0, xx: 0, yy: 0, xy: 0,
    left: w, right: -1, top: h, bottom: -1 }));
  let backgroundSamples = 0, unmarkedInk = 0;
  const quadrants = new Uint32Array(4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = Math.floor((y + .5) * height / h) * width + Math.floor((x + .5) * width / w);
    const owner = owners[p], i = p * 4;
    if (!owner && original[i + 3] === 255 && distance(original, i, baseColor) <= 24) {
      backgroundSamples++;
      quadrants[Number(x >= w / 2) + 2 * Number(y >= h / 2)]++;
    }
    if (!owner && original[i + 3] >= 250 && distance(original, i, baseColor) > 42) unmarkedInk++;
    const label = labels[y * w + x];
    if (!label) continue;
    const stats = counts[label - 1];
    stats.size++;
    stats.x += x; stats.y += y; stats.xx += x * x; stats.yy += y * y; stats.xy += x * y;
    stats.left = Math.min(stats.left, x); stats.right = Math.max(stats.right, x);
    stats.top = Math.min(stats.top, y); stats.bottom = Math.max(stats.bottom, y);
    if (owner && !design.has(owner)) stats.foreground++;
    if (design.has(owner)) stats.byOwner.set(owner, (stats.byOwner.get(owner) || 0) + 1);
    if (distance(original, i, baseColor) > 42 && distance(plate, i, baseColor) < 24) stats.supported++;
  }
  // A scene, photograph or full-bleed illustration cannot be repaired from
  // a single ink color. Demand visible samples on every side of the artwork.
  if (backgroundSamples < w * h * .4 || quadrants.some(n => n < w * h * .014)) return names;

  const assignments = new Map(), seen = new Map(), sweeps = new Set();
  function qualifies(stats, index) {
    if (!stats.size || stats.foreground >= stats.size * .35) return false;
    if (flat.motifs[index].name === 'Halftone pattern' || stats.byOwner.size) return true;
    const sides = Number(stats.left === 0) + Number(stats.right === w - 1) +
      Number(stats.top === 0) + Number(stats.bottom === h - 1);
    if (sides >= 2) return true;
    // The axes of an independent sweep follow a long narrow path. Avoid
    // promoting letters and compact mascot markings on an unlabeled scene.
    if (!sides && !hadRegisteredObjects) return false;
    const n = stats.size, xx = stats.xx / n - (stats.x / n) ** 2, yy = stats.yy / n - (stats.y / n) ** 2;
    const xy = stats.xy / n - stats.x * stats.y / (n * n);
    const spread = xx + yy, axis = Math.hypot(xx - yy, 2 * xy);
    return (spread + axis) > 8 * (spread - axis) && Math.abs(xy) > .65 * Math.sqrt(xx * yy);
  }
  const decorativeCount = counts.filter(qualifies).length;
  for (const [index, stats] of counts.entries()) {
    if (!qualifies(stats, index)) continue;
    const [overlap, amount] = [...stats.byOwner].sort((a, b) => b[1] - a[1])[0] || [0, 0];
    if (stats.byOwner.size > 1 || (amount && amount < stats.size * .55)) continue;
    const name = flat.motifs[index].name;
    const longSweep = Math.max((stats.right - stats.left + 1) / w, (stats.bottom - stats.top + 1) / h) >= .48;
    const onlyDecoration = !hadRegisteredObjects && longSweep && stats.size >= unmarkedInk * .96;
    if (!overlap && name !== 'Halftone pattern' && decorativeCount < 2 && !onlyDecoration && stats.supported < stats.size * .65) continue;
    let owner = overlap;
    if (owner && seen.has(owner)) {
      if (!seen.get(owner).every(other => separateAreas(stats, other, Math.min(w, h) * .04))) continue;
      owner = 0;
    }
    if (!owner) {
      if (!available.length || used.size >= MAX_VELA_OBJECTS) continue;
      owner = available.shift();
      used.add(owner);
    }
    if (overlap) {
      if (!seen.has(overlap)) seen.set(overlap, []);
      seen.get(overlap).push(stats);
    }
    const cx = stats.x / stats.size / w, cy = stats.y / stats.size / h;
    const vertical = cy < .38 ? 'upper' : cy > .62 ? 'lower' : '';
    const horizontal = cx < .38 ? 'left' : cx > .62 ? 'right' : '';
    const location = [vertical, horizontal].filter(Boolean).join(' ') || 'center';
    names.set(owner, name + ' (' + location + ')');
    if (name === 'Accent sweep') sweeps.add(owner);
    assignments.set(index + 1, { owner, overlap });
  }
  if (!assignments.size) return names;

  // Estimate the visible base locally. This follows gentle blue-to-blue
  // shading across a jersey instead of painting a rectangular solid patch.
  const excluded = new Uint8Array(owners.length);
  for (let p = 0; p < owners.length; p++) {
    excluded[p] = owners[p] || distance(original, p * 4, baseColor) > 16 ? 1 : 0;
  }
  const backdrop = await estimateBackdrop({ data: original, width, height }, excluded);
  if (!backdrop) return new Map();
  const fill = await sharp(backdrop).resize(width, height, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = y * width + x, i = p * 4;
    const label = labels[Math.floor((y + .5) * h / height) * w + Math.floor((x + .5) * w / width)];
    const assignment = assignments.get(label);
    if (!assignment || !original[i + 3]) continue;
    if (owners[p] && owners[p] !== assignment.overlap) {
      // The mask sometimes crosses a sweep that VELA also left visible on its
      // plate. Only reclaim ink continuous with the recognized accent, and
      // never touch a logo, lettering, or another labeled design element.
      if (!graphicSlots.includes(owners[p]) || !sweeps.has(assignment.owner) ||
        colorDifference(original, plate, i) > 32 || distance(plate, i, baseColor) < 55) continue;
    }
    if (!owners[p] && colorDifference(original, fill, i) <= 2) continue;
    owners[p] = assignment.owner;
    plate.writeUInt32LE(fill.readUInt32LE(i), i);
  }
  extendSweepTones(original, plate, owners, fill, sweeps, width, height);
  // When the exposed print verifies an almost uniform ground throughout the
  // canvas, also discard colored impressions left by VELA underneath objects.
  // The source pixels and their real coverage are retained in the cutouts.
  let exposed = 0, matching = 0;
  for (let p = 0; p < owners.length; p++) {
    if (owners[p] || original[p * 4 + 3] !== 255) continue;
    exposed++;
    if (colorDifference(original, fill, p * 4) <= 12) matching++;
  }
  if (exposed > owners.length * .20 && matching > exposed * .975) {
    attachStrayInk(original, owners, fill, width, height, excluded);
    for (let p = 0; p < owners.length; p++) {
      const i = p * 4;
      if (owners[p] && original[i + 3] === 255) plate.writeUInt32LE(fill.readUInt32LE(i), i);
    }
  }
  return names;
}
