import sharp from 'sharp';

const clamp = v => Math.max(0, Math.min(1, v));
const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const difference = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

// Use medians inside each tile so a fine line or a speck cannot set the fill.
function sampleTile(raster, left, top, right, bottom) {
  const { width, height, data } = raster;
  const samples = [];
  for (const v of [.15, .5, .85]) for (const u of [.15, .5, .85]) {
    const x = Math.min(width - 1, Math.floor((left + (right - left) * u) * width));
    const y = Math.min(height - 1, Math.floor((top + (bottom - top) * v) * height));
    const k = (y * width + x) * 4;
    if (data[k + 3] >= 245) samples.push([data[k], data[k + 1], data[k + 2]]);
  }
  if (samples.length < 8) return null;
  const rgb = [0, 1, 2].map(c => median(samples.map(s => s[c])));
  return samples.filter(s => difference(s, rgb) <= 7).length >= 7 ? rgb : null;
}

// Correct low-frequency shadow only where the returned clean card and the
// exposed print agree on a smooth field. All placement uses native coordinates.
export async function cleanPackedBackdrop(plate, card, parts, tone) {
  const { width, height, data } = plate;
  const step = Math.max(3, Math.ceil(Math.max(width, height) / 100));
  const cols = Math.ceil(width / step), rows = Math.ceil(height / step);
  if (!parts.length || Math.min(cols, rows) < 4) return false;
  const radius = Math.max(3, Math.ceil(Math.min(width, height) * .16 / step));
  const distance = new Uint16Array(cols * rows).fill(radius);
  for (const part of parts) {
    const alpha = await sharp(part.image).ensureAlpha().extractChannel('alpha').raw().toBuffer();
    for (let y = 0; y < part.height; y++) for (let x = 0; x < part.width; x++) {
      if (alpha[y * part.width + x] > 64) {
        distance[Math.floor((part.top + y) * rows / height) * cols + Math.floor((part.left + x) * cols / width)] = 0;
      }
    }
  }
  for (let i = 0; i < distance.length; i++) {
    if (i % cols) distance[i] = Math.min(distance[i], distance[i - 1] + 1);
    if (i >= cols) distance[i] = Math.min(distance[i], distance[i - cols] + 1);
  }
  for (let i = distance.length - 1; i >= 0; i--) {
    if (i % cols < cols - 1) distance[i] = Math.min(distance[i], distance[i + 1] + 1);
    if (i + cols < distance.length) distance[i] = Math.min(distance[i], distance[i + cols] + 1);
  }
  const tiles = [], offsets = [];
  for (let i = 0; i < distance.length; i++) {
    const x = i % cols, y = Math.floor(i / cols);
    const bounds = [x / cols, y / rows, (x + 1) / cols, (y + 1) / rows];
    const guide = sampleTile(card, ...bounds), native = sampleTile(plate, ...bounds);
    if (!native || !guide || difference(guide, tone) > 20) continue;
    tiles[i] = { native, guide };
    if (distance[i] === radius && difference(native, guide) <= 32) {
      offsets.push(native.map((v, c) => v - guide[c]));
    }
  }
  if (offsets.length < Math.max(8, cols * rows * .008)) return false;
  const bias = [0, 1, 2].map(c => median(offsets.map(s => s[c])));
  if (offsets.filter(s => difference(s, bias) <= 8).length < offsets.length * 2 / 3) return false;

  // Average over nearby smooth tiles. A redrawn stripe can fall into a
  // neighboring tile on the guide. Unsupported regions fade out continuously.
  const grid = Buffer.alloc(cols * rows * 4);
  for (let i = 0; i < distance.length; i++) {
    if (distance[i] === radius) continue;
    const cx = i % cols, cy = Math.floor(i / cols), rgb = [0, 0, 0];
    let support = 0, deficit = 0;
    for (let y = Math.max(0, cy - 4); y <= Math.min(rows - 1, cy + 4); y++) {
      for (let x = Math.max(0, cx - 4); x <= Math.min(cols - 1, cx + 4); x++) {
        const sample = tiles[y * cols + x];
        if (!sample) continue;
        const w = Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / 7);
        const target = sample.guide.map((v, c) => Math.min(255, Math.max(0, v + bias[c])));
        for (let c = 0; c < 3; c++) rgb[c] += w * target[c];
        deficit += w * Math.max(...target.map((v, c) => v - sample.native[c]));
        support += w;
      }
    }
    if (support < 1) continue;
    for (let c = 0; c < 3; c++) grid[i * 4 + c] = Math.round(rgb[c] / support);
    const proximity = clamp((radius - distance[i]) / (radius * .35));
    grid[i * 4 + 3] = Math.round(255 * proximity * clamp(support / 6) * clamp((deficit / support - 2) / 6));
  }
  const field = await sharp(grid, { raw: { width: cols, height: rows, channels: 4 } })
    .resize(width, height, { fit: 'fill', kernel: 'linear' }).raw().toBuffer();
  let changed = false;
  for (let k = 0; k < data.length; k += 4) {
    if (!field[k + 3] || data[k + 3] !== 255) continue;
    const dr = field[k] - data[k], dg = field[k + 1] - data[k + 1], db = field[k + 2] - data[k + 2];
    const peak = Math.max(field[k], field[k + 1], field[k + 2]), drop = Math.max(dr, dg, db);
    if (drop < 3 || !peak) continue;
    const attenuation = drop / peak;
    const offHue = Math.max(Math.abs(dr - field[k] * attenuation), Math.abs(dg - field[k + 1] * attenuation),
      Math.abs(db - field[k + 2] * attenuation));
    const p = k / 4, gx = Math.floor((p % width + .5) * card.width / width);
    const gy = Math.floor((Math.floor(p / width) + .5) * card.height / height);
    const g = (gy * card.width + gx) * 4;
    const disagreement = Math.max(Math.abs(card.data[g] + bias[0] - data[k]),
      Math.abs(card.data[g + 1] + bias[1] - data[k + 1]), Math.abs(card.data[g + 2] + bias[2] - data[k + 2]));
    const weight = field[k + 3] / 255 * clamp((disagreement - 3) / 5) * clamp((drop - 2) / 6) * clamp((.65 - attenuation) / .12) *
      clamp((16 + .12 * drop - offHue) / 8);
    for (let c = 0; c < 3; c++) {
      const delta = Math.round((field[k + c] - data[k + c]) * weight * .95);
      data[k + c] += delta;
      changed ||= delta !== 0;
    }
  }
  return changed;
}
