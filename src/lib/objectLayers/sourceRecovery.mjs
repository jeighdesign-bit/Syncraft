import sharp from 'sharp';
import { readRaster } from './raster.mjs';
import { edgeCoverage, unmatteInk } from './layerEdges.mjs';
import { normalizeLunaInventory } from './layerInventory.mjs';
import { MAX_PIXELS, MAX_VELA_OBJECTS } from './review.mjs';
import { MAX_LAYER_PIXELS } from './sheetOutput.mjs';
import { completeBackgroundDesign } from './backgroundDesign.mjs';
import { recoverInsetGraphics } from './wholeObjects.mjs';
import { restorePrintedInteriors, cleanRecoveredEdges } from './foregroundMatte.mjs';

const difference = (data, i, rgb) => Math.max(Math.abs(data[i] - rgb[0]),
  Math.abs(data[i + 1] - rgb[1]), Math.abs(data[i + 2] - rgb[2]));

function broadFieldColors(data) {
  const bins = new Uint32Array(4096);
  let opaque = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] !== 255) continue;
    opaque++;
    bins[(data[i] >> 4) * 256 + (data[i + 1] >> 4) * 16 + (data[i + 2] >> 4)]++;
  }
  if (opaque < data.length / 4 * .98) return [];
  const colors = [];
  for (const bin of [...bins.keys()].filter(n => bins[n] >= opaque * .08).sort((a, b) => bins[b] - bins[a])) {
    const rgb = [(bin >> 8) * 16 + 8, (bin >> 4 & 15) * 16 + 8, (bin & 15) * 16 + 8];
    if (colors.every(color => difference(color, 0, rgb) > 48)) colors.push(rgb);
  }
  return colors;
}

// Group the full mark (including nearby disconnected letters) before testing its
// local surround. A border, a full-bleed field or a cluster of tiny dots is not
// a detached mark. The grouping blur is used for discovery only.
async function detachedMarks(data, w, h, tone) {
  const mask = Buffer.alloc(w * h);
  const integral = new Uint32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (difference(data, p * 4, tone) > 40) { mask[p] = 255; row++; }
      integral[(y + 1) * (w + 1) + x + 1] = integral[y * (w + 1) + x + 1] + row;
    }
  }
  const grouping = Math.max(1.2, Math.min(w, h) * .013);
  const grouped = await sharp(mask, { raw: { width: w, height: h, channels: 1 } })
    .blur(grouping).greyscale().threshold(8).raw().toBuffer();
  const queue = new Uint32Array(mask.length), marks = [];
  for (let i = 0; i < mask.length; i++) {
    if (!grouped[i]) continue;
    let end = 1, left = w, top = h, right = -1, bottom = -1, ink = 0;
    queue[0] = i; grouped[i] = 0;
    for (let head = 0; head < end; head++) {
      const p = queue[head], x = p % w, y = Math.floor(p / w);
      if (mask[p]) {
        left = Math.min(left, x); right = Math.max(right, x);
        top = Math.min(top, y); bottom = Math.max(bottom, y); ink++;
      }
      for (const n of [x ? p - 1 : -1, x + 1 < w ? p + 1 : -1, p - w, p + w]) {
        if (n < 0 || n >= mask.length || !grouped[n]) continue;
        grouped[n] = 0; queue[end++] = n;
      }
    }
    const width = right - left + 1, height = bottom - top + 1, area = width * height;
    const margin = Math.ceil(grouping * 2);
    if (ink < Math.max(12, mask.length * .0012) || ink < area * .12 || area > mask.length * .17 ||
        left < margin || right >= w - margin || top < margin || bottom >= h - margin ||
        width < 4 || height < 4 || width > height * 8 || height > width * 8) continue;
    marks.push({ left, top, right, bottom });
  }
  function clean(x, y, right, bottom) {
    const p = w + 1;
    return integral[bottom * p + right] - integral[bottom * p + x] -
      integral[y * p + right] + integral[y * p + x] === 0;
  }
  return { marks: marks.length <= 8 ? marks : [], clean };
}

function donorOffset({ data, width, height }, rect, tone, clean, w, h) {
  const { left, top, rw, rh } = rect;
  const anchors = [];
  for (let y = 0; y < rh; y += Math.max(1, Math.floor(rh / 11))) {
    for (let x = 0; x < rw; x += Math.max(1, Math.floor(rw / 11))) {
      const at = ((top + y) * width + left + x) * 4;
      if (difference(data, at, tone) < 26) anchors.push(at);
    }
  }
  if (anchors.length < 25) return null;
  const stride = Math.max(3, Math.ceil(Math.max(width, height) / 200));
  let best = null, bestError = Infinity;
  function evaluate(x, y) {
    if (!clean(Math.floor(x * w / width), Math.floor(y * h / height),
      Math.ceil((x + rw) * w / width), Math.ceil((y + rh) * h / height))) return;
    const offset = ((y - top) * width + x - left) * 4;
    let error = 0;
    for (const at of anchors) {
      error += Math.max(Math.abs(data[at] - data[at + offset]), Math.abs(data[at + 1] - data[at + offset + 1]),
        Math.abs(data[at + 2] - data[at + offset + 2]));
      if (error >= bestError) return;
    }
    best = { x, y, offset }; bestError = error;
  }
  for (let y = 0; y <= height - rh; y += stride) {
    for (let x = 0; x <= width - rw; x += stride) evaluate(x, y);
  }
  if (!best) return null;
  const { x, y } = best;
  for (let yy = Math.max(0, y - stride); yy <= Math.min(height - rh, y + stride); yy++) {
    for (let xx = Math.max(0, x - stride); xx <= Math.min(width - rw, x + stride); xx++) evaluate(xx, yy);
  }
  // A low-contrast printed field can vary by a few more levels between
  // repeats. cutMark also checks every donor pixel before using the patch.
  return bestError / anchors.length <= 12 ? best.offset : null;
}

// The stroke mask alone is not a clean repair boundary: bits of the original
// pattern between letters would otherwise reveal the entire shape when hidden.
// Bridge the interior and feather the outside of the footprint only.
function repairFootprint(mask, w, h, feather) {
  // Left and right convex envelopes of the ink bridge counters and disconnected lettering.
  const left = [], right = [];
  function add(side, x, y, sign) {
    while (side.length >= 2) {
      const [ax, ay] = side.at(-2), [bx, by] = side.at(-1);
      if (sign * ((bx - ax) * (y - by) - (by - ay) * (x - bx)) < 0) break;
      side.pop();
    }
    side.push([x, y]);
  }
  for (let y = 0; y < h; y++) {
    const row = mask.subarray(y * w, (y + 1) * w);
    const first = row.indexOf(1);
    if (first < 0) continue;
    add(left, first, y, 1); add(right, row.lastIndexOf(1), y, -1);
  }
  const falloff = new Uint8Array(mask.length);
  if (left.length < 2) return null;
  function edge(a, b, y) { return a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0]); }
  for (let y = left[0][1], l = 0, r = 0; y <= left.at(-1)[1]; y++) {
    while (l + 2 < left.length && left[l + 1][1] < y) l++;
    while (r + 2 < right.length && right[r + 1][1] < y) r++;
    falloff.fill(feather, y * w + Math.floor(edge(left[l], left[l + 1], y)), y * w + Math.ceil(edge(right[r], right[r + 1], y)) + 1);
  }
  for (let p = 0; p < mask.length; p++) {
    if (p % w) falloff[p] = Math.max(falloff[p], falloff[p - 1] - 1);
    if (p >= w) falloff[p] = Math.max(falloff[p], falloff[p - w] - 1);
  }
  for (let p = mask.length - 1; p >= 0; p--) {
    if (p % w < w - 1) falloff[p] = Math.max(falloff[p], falloff[p + 1] - 1);
    if (p < mask.length - w) falloff[p] = Math.max(falloff[p], falloff[p + w] - 1);
  }
  return falloff;
}

const directions = [[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[-1,1],[1,-1],[1,1]];

function nativeInk(data, core, w, h, x, y, tone, under) {
  const p = y * w + x, color = data.readUInt32LE(p * 4);
  const backgrounds = [], strokes = [];
  for (const [dx, dy] of directions) for (let d = 1; d <= 5; d++) {
    const xx = x + dx * d, yy = y + dy * d;
    if (xx < 0 || xx >= w || yy < 0 || yy >= h) break;
    const n = yy * w + xx;
    if (core[n]) strokes.push(data.readUInt32LE(n * 4));
    else if (difference(data, n * 4, tone) <= 28) { backgrounds.push(data.readUInt32LE(n * 4)); break; }
  }
  if (!backgrounds.length) return core[p] ? color : 0;
  let matte = 0xff000000;
  for (let k = 0; k < 24; k += 8) {
    const values = backgrounds.map(v => v >>> k & 255).sort((a, b) => a - b);
    matte |= values[values.length >> 1] << k;
  }
  // Fit a neighboring solid ink against the *visible source* matte. If a
  // pale boundary sample has no matching ink, it belongs to the cloth.
  let alpha = 1, foreground = color;
  for (const candidate of strokes) {
    const coverage = edgeCoverage(color, matte, candidate, 8);
    if (coverage !== null && coverage < alpha) { alpha = coverage; foreground = candidate; }
  }
  // Once ink is distinct from this field, preserve its original color exactly
  // when placed back over the repaired cloth. For near-matte edge pixels use
  // the fitted stroke color so the cloth cannot become a pale fringe on dark.
  if (core[p] && difference(data, p * 4, tone) > 44) return unmatteInk(color, under, alpha);
  if (!core[p] && (alpha === 1 || alpha < .025)) return 0;
  return ((Math.round(alpha * 255) << 24) | (foreground & 0xffffff)) >>> 0;
}

function cutMark(raster, rect, tone, donor, repaired) {
  const { width, data } = raster, { left, top, rw, rh } = rect;
  const mask = new Uint8Array(rw * rh), core = new Uint8Array(mask.length);
  const source = Buffer.alloc(mask.length * 4);
  for (let y = 0; y < rh; y++) {
    const start = ((top + y) * width + left) * 4;
    data.copy(source, y * rw * 4, start, start + rw * 4);
  }
  for (let p = 0; p < mask.length; p++) {
    const y = Math.floor(p / rw), x = p % rw, at = ((y + top) * width + x + left) * 4;
    if (data[at + 3] !== 255 || data[at + donor + 3] !== 255 || difference(data, at + donor, tone) > 39) return null;
    if (difference(source, p * 4, tone) <= 34) continue;
    if (!x || !y || x === rw - 1 || y === rh - 1) return null;
    core[p] = 1;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) mask[p + dy * rw + dx] = 1;
  }
  const feather = Math.max(2, Math.min(12, Math.round(Math.min(rw, rh) / 10)));
  if (!core.includes(1)) return null;
  const footprint = repairFootprint(mask, rw, rh, feather);
  if (!footprint) return null;
  const image = Buffer.alloc(source.length);
  for (let p = 0; p < mask.length; p++) {
    if (!footprint[p]) continue;
    const x = p % rw, y = Math.floor(p / rw), at = ((top + y) * width + left + x) * 4;
    const weight = footprint[p] / feather;
    for (let k = 0; k < 3; k++) repaired[at + k] = Math.round(data[at + k] + weight * (data[at + donor + k] - data[at + k]));
    if (mask[p]) image.writeUInt32LE(nativeInk(source, core, rw, rh, x, y, tone, repaired.readUInt32LE(at)), p * 4);
  }
  restorePrintedInteriors(image, data, repaired, repaired, left, top, rw, width);
  cleanRecoveredEdges(image, data, repaired, repaired, left, top, rw, width);
  return image;
}

const png = (data, width, height) => sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();

export async function recoverSourceLayers(source, inventory, { intactPrint = false } = {}) {
  const { data, info } = await sharp(source, { limitInputPixels: MAX_PIXELS }).resize({ width: 400, height: 400, fit: 'inside', withoutEnlargement: true })
    .toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const tones = broadFieldColors(data), w = info.width, h = info.height;
  if (!tones.length) return null;
  const raster = await readRaster(source), { width, height } = raster;
  const repaired = Buffer.from(raster.data), parts = [], hints = normalizeLunaInventory(inventory)?.items ?? [];
  let pixels = width * height;
  for (const tone of tones) {
    const { marks, clean } = await detachedMarks(data, w, h, tone);
    for (const mark of marks) {
      const padding = Math.max(2, Math.min(12, Math.round(Math.min((mark.right - mark.left) * width / w, (mark.bottom - mark.top) * height / h) / 8)));
      const left = Math.max(0, Math.floor((mark.left - 1) * width / w) - padding), top = Math.max(0, Math.floor((mark.top - 1) * height / h) - padding);
      const rw = Math.min(width, Math.ceil((mark.right + 2) * width / w) + padding) - left;
      const rh = Math.min(height, Math.ceil((mark.bottom + 2) * height / h) + padding) - top;
      if (parts.length >= MAX_VELA_OBJECTS || pixels + rw * rh > MAX_LAYER_PIXELS) continue;
      if (parts.some(p => left < p.left + p.width && left + rw > p.left && top < p.top + p.height && top + rh > p.top)) continue;
      const rect = { left, top, rw, rh };
      const donor = donorOffset(raster, rect, tone, clean, w, h);
      if (donor === null) continue;
      const ink = cutMark(raster, rect, tone, donor, repaired);
      if (!ink) continue;
      pixels += rw * rh;
      const box = [mark.left / w, mark.top / h, (mark.right + 1) / w, (mark.bottom + 1) / h].map(v => v * 1000);
      const matched = hints.filter(hint => {
        const [l, t, r, b] = hint.box;
        const overlap = Math.max(0, Math.min(r, box[2]) - Math.max(l, box[0])) * Math.max(0, Math.min(b, box[3]) - Math.max(t, box[1]));
        return overlap >= .7 * Math.max((r - l) * (b - t), (box[2] - box[0]) * (box[3] - box[1]));
      });
      const hint = matched.length === 1 ? matched[0] : null;
      const id = parts.length + 1;
      parts.push({ id, group: hint?.group ?? 'Graphics', name: hint?.name ?? 'Graphic ' + id,
        left, top, width: rw, height: rh, image: await png(ink, rw, rh) });
    }
  }
  const base = { id: 0, group: '', name: 'Base artwork', sourceRecovered: true,
    sourceDesignChecked: true, visibleDesignCutouts: true, left: 0, top: 0, width, height,
    image: parts.length ? await png(repaired, width, height) : source };
  if (intactPrint) {
    if (parts.length) return [base, ...parts];
    const inset = await recoverInsetGraphics(source, raster, tones);
    if (inset) return inset;
  }
  const layers = await completeBackgroundDesign([base, ...parts]);
  if (layers.length > 1) return layers;
  if (intactPrint) return null;
  const inset = await recoverInsetGraphics(source, raster, tones);
  return inset ? completeBackgroundDesign(inset) : null;
}
