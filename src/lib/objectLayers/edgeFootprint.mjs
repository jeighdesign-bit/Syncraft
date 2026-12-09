import { colorDistance, containsInk } from './edgeBackdrop.mjs';

// A sparse mask can leave the source's blue-on-blue shading between the blades
// of a ball or inside a net. Estimate the ground across those enclosed spans
// using actual exposed ink outside the object on both axes.
export function cleanFootprint(original, plate, owners, width, height, layer, tone, soft) {
  const { left, top, width: w, height: h, owner } = layer;
  const rowMin = new Int32Array(h).fill(w), rowMax = new Int32Array(h).fill(-1);
  const colMin = new Int32Array(w).fill(h), colMax = new Int32Array(w).fill(-1);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (owners[(top + y) * width + left + x] !== owner) continue;
    rowMin[y] = Math.min(rowMin[y], x); rowMax[y] = Math.max(rowMax[y], x);
    colMin[x] = Math.min(colMin[x], y); colMax[x] = Math.max(colMax[x], y);
  }
  function outside(x, y, dx, dy) {
    let r = 0, g = 0, b = 0, count = 0;
    for (let d = 5; d <= 36; d += 2) {
      const sx = left + x + dx * d, sy = top + y + dy * d;
      if (sx < 0 || sy < 0 || sx >= width || sy >= height) break;
      const p = sy * width + sx, color = original.readUInt32LE(p * 4);
      if (owners[p] || color >>> 24 !== 255 || colorDistance(color, tone) > 15) continue;
      r += color & 255; g += (color >>> 8) & 255; b += (color >>> 16) & 255; count++;
    }
    return count ? ((0xff000000 | Math.round(r / count) | Math.round(g / count) << 8 | Math.round(b / count) << 16) >>> 0) : tone;
  }
  const sample = (bounds, vertical, direction) => bounds.map((v, i) => vertical
    ? outside(i, v, 0, direction) : outside(v, i, direction, 0));
  const r0 = sample(rowMin, false, -1), r1 = sample(rowMax, false, 1);
  const c0 = sample(colMin, true, -1), c1 = sample(colMax, true, 1);
  for (let y = 0; y < h; y++) for (let x = rowMin[y]; x <= rowMax[y]; x++) {
    if (y < colMin[x] || y > colMax[x]) continue;
    const p = (top + y) * width + left + x, i = p * 4;
    if ((owners[p] && owners[p] !== owner) || original[i + 3] !== 255 || plate[i + 3] !== 255) continue;
    const source = original.readUInt32LE(i), base = plate.readUInt32LE(i);
    if (colorDistance(base, tone) > 30 && (!owners[p] || (colorDistance(source, tone) > 20 && !containsInk(base, source, tone)))) continue;
    const fx = (x - rowMin[y]) / Math.max(1, rowMax[y] - rowMin[y]);
    const fy = (y - colMin[x]) / Math.max(1, colMax[x] - colMin[x]);
    let ground = 0xff000000;
    for (let shift = 0; shift < 24; shift += 8) {
      const a = (r0[y] >>> shift) & 255, b = (r1[y] >>> shift) & 255;
      const c = (c0[x] >>> shift) & 255, d = (c1[x] >>> shift) & 255;
      ground |= Math.round((a + (b - a) * fx + c + (d - c) * fy) / 2) << shift;
    }
    if (!owners[p]) {
      if (colorDistance(source, ground) <= 2) continue;
      owners[p] = owner;
      soft[p] = 1;
    } else {
      soft[p] = colorDistance(source, ground) <= 30 ? 1 : 2;
    }
    plate.writeUInt32LE(ground >>> 0, i);
  }
}

// A shallow tonal change does not justify an opaque blue polygon when the
// user moves the object. Recover a sparse ink contribution and adjust only
// clipped base channels so their original 8-bit composite is exact.
export function transferTone(source, base, repaired, offset) {
  const delta = colorDistance(source, base);
  const alpha = Math.max(1, Math.min(128, delta * 2));
  let ink = alpha << 24, ground = 0xff000000;
  for (let shift = 0; shift < 24; shift += 8) {
    const s = (source >>> shift) & 255;
    let b = (base >>> shift) & 255;
    const f = Math.max(0, Math.min(255, Math.round(b + (s - b) * 255 / alpha)));
    b = Math.max(0, Math.min(255, Math.round((s * 255 - f * alpha) / (255 - alpha))));
    ink |= f << shift; ground |= b << shift;
  }
  repaired.writeUInt32LE(ground >>> 0, offset);
  return ink >>> 0;
}
