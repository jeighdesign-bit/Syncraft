import sharp from 'sharp';

export async function chooseMatte(source) {
  const sample = await sharp(source).resize(96, 96, { fit: 'inside' }).removeAlpha().toColourspace('srgb').raw().toBuffer();
  const keys = [[255, 0, 255], [0, 255, 0], [0, 255, 255], [255, 0, 0]];
  function frequency(key) {
    let hits = 0;
    for (let p = 0; p < sample.length; p += 3) if (key.every((v, i) => Math.abs(sample[p + i] - v) < 90)) hits++;
    return hits;
  }
  return keys.map(key => ({ key, count: frequency(key) })).sort((a, b) => a.count - b.count)[0].key;
}

// A color - key edge is a mixture of foreground ink and the working matte.
// Recover coverage from nearby ink colors before resizing onto the white sheet.
export function removeSheetMatte(data, width, key, radius = 8) {
  const length = data.length / 4, distance = new Uint8Array(length), limit = Math.min(64, Math.max(4, radius));
  const bins = new Map();
  for (let i = 0; i < length; i++) {
    const p = i * 4, r = data[p], g = data[p + 1], b = data[p + 2];
    const difference = Math.max(Math.abs(r - key[0]), Math.abs(g - key[1]), Math.abs(b - key[2]));
    if (difference <= 32 || !data[p + 3]) { data[p + 3] = 0; continue; }
    const x = i % width;
    distance[i] = Math.min(limit + 1, x ? distance[i - 1] + 1 : limit + 1, i >= width ? distance[i - width] + 1 : limit + 1);
    if (difference < 100 || (i % 5 !== 0 && length > 4096)) continue;
    const bucket = (r >> 4) * 256 + (g >> 4) * 16 + (b >> 4);
    const color = bins.get(bucket) || { count: 0, sum: [0, 0, 0] };
    color.count++;
    color.sum[0] += r; color.sum[1] += g; color.sum[2] += b;
    bins.set(bucket, color);
  }
  const colors = [...bins.values()].sort((a, b) => b.count - a.count);
  const palette = colors.filter(c => c.count >= (colors[0]?.count || 0) * .025).slice(0, 16).map(c => {
    const rgb = c.sum.map(n => n / c.count), ray = rgb.map((v, k) => v - key[k]);
    return { ray, norm: ray.reduce((sum, n) => sum + n * n, 0) };
  });
  for (let i = length - 1; i >= 0; i--) {
    if (!distance[i]) continue;
    const x = i % width;
    distance[i] = Math.min(distance[i], x + 1 < width ? distance[i + 1] + 1 : limit + 1,
      i + width < length ? distance[i + width] + 1 : limit + 1);
    if (distance[i] > limit) continue;
    const p = i * 4;
    const r = data[p] - key[0], g = data[p + 1] - key[1], b = data[p + 2] - key[2];
    let bestError = 24 * 24, alpha = 1;
    for (const { ray, norm } of palette) {
      const a = (r * ray[0] + g * ray[1] + b * ray[2]) / norm;
      if (a <= 0 || a >= .995) continue;
      const error = (r - a * ray[0]) ** 2 + (g - a * ray[1]) ** 2 + (b - a * ray[2]) ** 2;
      if (error < bestError) { bestError = error; alpha = a; }
    }
    if (alpha < 1) {
      for (let k = 0; k < 3; k++) {
        data[p + k] = Math.max(0, Math.min(255, Math.round(key[k] + (data[p + k] - key[k]) / alpha)));
      }
      data[p + 3] = Math.round(data[p + 3] * alpha);
    }
  }
}
