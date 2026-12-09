import sharp from 'sharp';
import { components } from './flatPatterns.mjs';
import { colorDistance } from './edgeBackdrop.mjs';
import { edgeCoverage, unmatteInk } from './layerEdges.mjs';
import { BACKGROUND_DESIGN, MAX_VELA_OBJECTS } from './review.mjs';
import { MAX_LAYER_PIXELS } from './sheetOutput.mjs';

const raw = raster => sharp(raster.data, { raw: { width: raster.width, height: raster.height, channels: 4 } });

// Provider paper may contain slight compression noise. A visibly decorated
// first card cannot certify a solid base underneath independent motif cards.
export function plainBase(data) {
  const sample = [[], [], [], []];
  const step = Math.max(1, Math.floor(data.length / 4 / 4096)) * 4;
  for (let k = 0; k < data.length; k += step) {
    for (let c = 0; c < 4; c++) sample[c].push(data[k + c]);
  }
  const color = Buffer.from(sample.map(values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]));
  const rgba = color.readUInt32LE();
  let differing = 0;
  for (let k = 0; k < data.length; k += 4) {
    if (Math.abs(data[k + 3] - color[3]) > 12 || (color[3] > 0 && colorDistance(data.readUInt32LE(k), rgba) > 14)) {
      if (++differing > data.length / 4 * .001) return null;
    }
  }
  return color;
}

// Only split a combined provider card when both it and the native print show
// the same spatially isolated motifs on a broad, nearly uniform substrate.
// Group occupied areas across narrow gaps regardless of pigment.
async function motifMap(raster, w, h) {
  const pixels = await raw(raster).resize(w, h, { fit: 'fill' }).raw().toBuffer();
  const bins = new Map();
  for (let k = 0; k < pixels.length; k += 4) {
    if (pixels[k + 3] < 200) continue;
    const key = (pixels[k] >> 4) * 256 + (pixels[k + 1] >> 4) * 16 + (pixels[k + 2] >> 4);
    const bin = bins.get(key) ?? [0, 0, 0, 0];
    for (let c = 0; c < 3; c++) bin[c] += pixels[k + c];
    bin[3]++;
    bins.set(key, bin);
  }
  const dominant = [...bins.values()].sort((a, b) => b[3] - a[3])[0];
  if (!dominant || dominant[3] < w * h * .30) return null;
  const tone = Buffer.from([...dominant.slice(0, 3).map(v => Math.round(v / dominant[3])), 255]).readUInt32LE();
  const occupied = new Uint8Array(w * h), radius = Math.max(1, Math.round(Math.min(w, h) * .022));
  for (let p = 0; p < occupied.length; p++) {
    if (pixels[p * 4 + 3] < 200 || colorDistance(pixels.readUInt32LE(p * 4), tone) < 24) continue;
    const x = p % w, y = Math.floor(p / w);
    for (let yy = Math.max(0, y - radius); yy <= Math.min(h - 1, y + radius); yy++) {
      occupied.fill(1, yy * w + Math.max(0, x - radius), yy * w + Math.min(w, x + radius + 1));
    }
  }
  const found = components(occupied, w, h);
  if (!found || !found.regions.length || found.regions.some(r => r.area < Math.max(16, w * h * .004))) return null;
  return { ...found, tone, height: h };
}

function correspondingRegions(native, guide) {
  if (native.regions.length !== guide.regions.length || colorDistance(native.tone, guide.tone) > 42) return false;
  const used = new Set();
  for (const a of native.regions) {
    const matches = guide.regions.filter(b => {
      const overlap = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left) + 1) *
        Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) + 1);
      const sameEdge = (a.top === 0 && b.top === 0) || (a.bottom === native.height - 1 && b.bottom === native.height - 1);
      return overlap >= (sameEdge ? .48 : .58) * Math.max(a.w * a.h, b.w * b.h);
    });
    if (matches.length !== 1 || used.has(matches[0].id)) return false;
    used.add(matches[0].id);
  }
  return true;
}

function regionName(r, w, h, i) {
  if (r.w >= w * .5 && r.top === 0 && r.bottom < h - 1) return 'Upper border';
  if (r.w >= w * .5 && r.bottom === h - 1 && r.top > 0) return 'Lower border';
  if (r.h >= h * .5 && r.left === 0 && r.right < w - 1) return 'Left border';
  if (r.h >= h * .5 && r.right === w - 1 && r.left > 0) return 'Right border';
  return 'Background motif ' + (i + 1);
}

export async function splitCombinedBackground(base, guide, existing, firstId) {
  const { width, height } = base, scale = Math.min(1, 160 / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  if (Math.min(w, h) < 12) return null;
  const native = await motifMap(base, w, h);
  if (!native || native.regions.length > Math.min(8, MAX_VELA_OBJECTS - existing.length)) return null;
  const evidence = guide === base ? native : await motifMap(guide, w, h);
  if (!evidence || !correspondingRegions(native, evidence)) return null;
  const ground = Buffer.from(base.data), parts = [];
  let budget = width * height + existing.reduce((sum, p) => sum + p.width * p.height, 0);
  for (const [i, region] of native.regions.entries()) {
    const left = Math.floor(region.left * width / w), top = Math.floor(region.top * height / h);
    const rw = Math.ceil((region.right + 1) * width / w) - left, rh = Math.ceil((region.bottom + 1) * height / h) - top;
    budget += rw * rh;
    if (budget > MAX_LAYER_PIXELS) return null;
    const ink = Buffer.alloc(rw * rh * 4), holes = new Uint8Array(rw * rh);
    for (let y = top; y < top + rh; y++) for (let x = left; x < left + rw; x++) {
      const local = (y - top) * rw + x - left;
      const cell = Math.floor(y * h / height) * w + Math.floor(x * w / width);
      const p = (y * width + x) * 4, color = base.data.readUInt32LE(p);
      if (native.map[cell] !== region.id || colorDistance(color, native.tone) <= 13) { holes[local] = 1; continue; }
      ink.writeUInt32LE(color, local * 4);
      ground.writeUInt32LE(native.tone, p);
    }
    // A small ground-colored ink dot embedded in a printed panel belongs to
    // that panel. Open gaps between contours remain transparent.
    const gaps = components(holes, rw, rh);
    if (!gaps) return null;
    const dotLimit = Math.max(4, Math.min(width, height) ** 2 * .00016);
    const dots = new Set(gaps.regions.filter(r => !r.edge && r.area <= dotLimit).map(r => r.id));
    for (let q = 0; q < holes.length; q++) {
      const x = q % rw, y = Math.floor(q / rw), p = ((top + y) * width + left + x) * 4;
      if (dots.has(gaps.map[q])) {
        ink.writeUInt32LE(base.data.readUInt32LE(p), q * 4);
        ground.writeUInt32LE(native.tone, p);
      } else if (!holes[q] && x > 0 && x + 1 < rw && y > 0 && y + 1 < rh) {
        const neighbors = [q - 1, q + 1, q - rw, q + rw];
        if (!neighbors.some(n => holes[n] && !dots.has(gaps.map[n]))) continue;
        const color = base.data.readUInt32LE(p);
        let coverage = 1;
        for (const n of neighbors) {
          const at = ((top + Math.floor(n / rw)) * width + left + n % rw) * 4;
          const mix = edgeCoverage(color, native.tone, base.data.readUInt32LE(at), 3);
          if (mix !== null) coverage = Math.min(coverage, mix);
        }
        if (coverage < 1) ink.writeUInt32LE(unmatteInk(color, native.tone, coverage), q * 4);
      }
    }
    parts.push({ id: firstId + i, group: BACKGROUND_DESIGN, name: regionName(region, w, h, i),
      left, top, width: rw, height: rh, image: await raw({ data: ink, width: rw, height: rh }).png().toBuffer() });
  }
  // Reject a proposed split that would erase a gradient, transparency or
  // substantial residual print when the remaining substrate becomes solid.
  let residual = 0;
  for (let k = 0; k < ground.length; k += 4) {
    if (ground[k + 3] < 248) return null;
    if (colorDistance(ground.readUInt32LE(k), native.tone) > 16) residual++;
    ground.writeUInt32LE(native.tone, k);
  }
  if (residual > width * height * .002) return null;
  return { image: await raw({ data: ground, width, height }).png().toBuffer(), parts };
}
