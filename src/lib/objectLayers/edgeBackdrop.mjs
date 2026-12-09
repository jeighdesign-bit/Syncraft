const red = color => color & 255;
const green = color => (color >>> 8) & 255;
const blue = color => (color >>> 16) & 255;
const opaque = (r, g, b) => (0xff000000 | Math.round(b) << 16 | Math.round(g) << 8 | Math.round(r)) >>> 0;
export const colorDistance = (a, b) => Math.max(Math.abs(red(a) - red(b)), Math.abs(green(a) - green(b)), Math.abs(blue(a) - blue(b)));
const directions = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]];

// Resizing a plate with a leftover white stroke produces many intermediate
// blues. Look for the same ink mixed into the ground, including small ringing.
export function containsInk(plate, source, tone) {
  const r = red(source) - red(tone), g = green(source) - green(tone), b = blue(source) - blue(tone);
  const norm = r * r + g * g + b * b;
  if (norm < 25 ** 2) return false;
  const pr = red(plate) - red(tone), pg = green(plate) - green(tone), pb = blue(plate) - blue(tone);
  const t = (r * pr + g * pg + b * pb) / norm;
  return t >= 0 && t <= 1.15 && Math.max(Math.abs(pr - t * r), Math.abs(pg - t * g), Math.abs(pb - t * b)) < 28;
}

function medianColor(colors) {
  const middle = Math.floor(colors.length / 2);
  const channel = read => colors.map(read).sort((a, b) => a - b)[middle];
  return opaque(channel(red), channel(green), channel(blue));
}

// When one base color is independently supported by the clean plate AND the
// exposed original, use the original tone to bridge holes without copying a
// low-contrast imprint or a white fleck from the generated plate.
export function dominantBackdrop(original, plate, owners, width, height, layer) {
  const stride = Math.max(1, Math.ceil(Math.sqrt(layer.width * layer.height / 18000)));
  const clean = [], visible = [];
  for (let y = Math.max(0, layer.top - 6); y < Math.min(height, layer.top + layer.height + 6); y += stride) {
    for (let x = Math.max(0, layer.left - 6); x < Math.min(width, layer.left + layer.width + 6); x += stride) {
      const p = y * width + x;
      if (owners[p] === layer.owner && plate[p * 4 + 3] === 255) clean.push(plate.readUInt32LE(p * 4));
      if (!owners[p] && original[p * 4 + 3] === 255) visible.push(original.readUInt32LE(p * 4));
    }
  }
  if (clean.length < 8 || visible.length < 8) return -1;
  const plateTone = medianColor(clean);
  const matching = visible.filter(color => colorDistance(color, plateTone) <= 22);
  if (matching.length < visible.length / 2) return -1;
  const trusted = clean.filter(color => colorDistance(color, plateTone) <= 22).length;
  const required = matching.length > visible.length * .85 ? .70 : .86;
  return trusted >= clean.length * required ? medianColor(matching) : -1;
}

// Learn the visible background from unmasked source pixels. Mixed tiles (a
// pattern, text, a color boundary) cannot supply a backdrop. Holes can be
// bridged only where independent directions agree on the missing color.
export function smoothBackdrop(original, owners, width, height) {
  const size = Math.max(6, Math.ceil(Math.max(width, height) / 128));
  // A VELA mask can miss several pixels of the original outline. Excluding
  // that band also keeps a leftover stroke from becoming a background sample.
  const guard = Math.min(10, Math.max(3, Math.ceil(Math.max(width, height) / 320) + 1));
  const distance = new Uint8Array(owners.length);
  for (let p = 0; p < owners.length; p++) {
    if (!owners[p]) distance[p] = Math.min(guard, p % width ? distance[p - 1] + 1 : guard, p >= width ? distance[p - width] + 1 : guard);
  }
  for (let p = owners.length - 1; p >= 0; p--) {
    if (distance[p]) distance[p] = Math.min(distance[p], p % width + 1 < width ? distance[p + 1] + 1 : guard,
      p + width < owners.length ? distance[p + width] + 1 : guard);
  }
  const cols = Math.ceil(width / size), rows = Math.ceil(height / size);
  const tiles = new Float64Array(cols * rows).fill(-1);
  const mixed = -2;
  const stride = Math.max(1, Math.floor(size / 8));
  for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) {
    const colors = [];
    for (let y = cy * size; y < Math.min(height, (cy + 1) * size); y += stride) {
      for (let x = cx * size; x < Math.min(width, (cx + 1) * size); x += stride) {
        const p = y * width + x;
        if (distance[p] < guard || original[p * 4 + 3] !== 255) continue;
        colors.push(original.readUInt32LE(p * 4));
      }
    }
    if (colors.length < 5) continue;
    const median = medianColor(colors);
    const close = colors.reduce((n, color) => n + Number(colorDistance(color, median) <= 10), 0);
    tiles[cy * cols + cx] = close >= colors.length * .88 ? median : mixed;
  }
  const field = tiles.slice();
  for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) {
    const index = cy * cols + cx;
    if (tiles[index] !== -1) continue;
    const samples = [];
    for (const [dx, dy] of directions) {
      for (let step = 1; step <= 24; step++) {
        const x = cx + dx * step, y = cy + dy * step;
        if (x < 0 || y < 0 || x >= cols || y >= rows) break;
        const color = tiles[y * cols + x];
        if (color === mixed) break;
        if (color < 0) continue;
        samples.push({ color, weight: 1 / (step * Math.hypot(dx, dy)) });
        break;
      }
    }
    if (samples.length < 4 || samples.some(s => colorDistance(s.color, samples[0].color) > 18)) continue;
    let r = 0, g = 0, b = 0, weights = 0;
    for (const { color, weight } of samples) {
      r += red(color) * weight; g += green(color) * weight; b += blue(color) * weight; weights += weight;
    }
    field[index] = opaque(r / weights, g / weights, b / weights);
  }
  return (x, y) => {
    const gx = Math.max(0, (x + .5) / size - .5), gy = Math.max(0, (y + .5) / size - .5);
    const x0 = Math.floor(gx), y0 = Math.floor(gy), x1 = Math.min(cols - 1, x0 + 1), y1 = Math.min(rows - 1, y0 + 1);
    const a = field[y0 * cols + x0], b = field[y0 * cols + x1], c = field[y1 * cols + x0], d = field[y1 * cols + x1];
    if (Math.min(a, b, c, d) < 0 || colorDistance(a, b) > 18 || colorDistance(a, c) > 18 || colorDistance(a, d) > 18) return -1;
    const fx = gx - x0, fy = gy - y0;
    const blend = channel => (channel(a) * (1 - fx) + channel(b) * fx) * (1 - fy) + (channel(c) * (1 - fx) + channel(d) * fx) * fy;
    return opaque(blend(red), blend(green), blend(blue));
  };
}
