import sharp from 'sharp';

// Conservative offline fallback for isolated graphics on a transparent or
// nearly uniform field. Complex scenes need semantic masks.
export async function isolatedGraphics(source) {
  const { data, info: { width, height } } = await sharp(source)
    .resize({ width: 384, height: 384, fit: 'inside', withoutEnlargement: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const size = width * height, border = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) if (!x || !y || x === width - 1 || y === height - 1) border.push((y * width + x) * 4);
  }
  const transparent = border.filter(p => data[p + 3] < 12).length > border.length * 0.9;
  const base = [0, 1, 2].map(k => border.map(p => data[p + k]).sort((a, b) => a - b)[Math.floor(border.length / 2)]);
  const distance = p => Math.max(...base.map((color, k) => Math.abs(color - data[p + k])));
  if (!transparent && border.filter(p => distance(p) < 20).length < border.length * 0.93) return [];
  const ink = Buffer.alloc(size);
  for (let i = 0; i < size; i++) ink[i] = data[i * 4 + 3] > 10 && (transparent || distance(i * 4) > 24) ? 255 : 0;
  // Connect nearby decorative marks before finding islands, but keep original
  // gaps and holes in the actual mask.
  const connected = await sharp(ink, { raw: { width, height, channels: 1 } })
    .blur(Math.max(1, Math.min(width, height) / 110)).threshold(9).greyscale().raw().toBuffer();
  const islands = [], queue = new Int32Array(size);
  for (let start = 0; start < size; start++) {
    if (!connected[start]) continue;
    let head = 0, tail = 1, left = width, right = -1, top = height, bottom = -1;
    queue[0] = start;
    connected[start] = 0;
    const pixels = [];
    while (head < tail) {
      const i = queue[head++], x = i % width, y = Math.floor(i / width);
      if (ink[i]) {
        pixels.push(i); left = Math.min(left, x); right = Math.max(right, x);
        top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
      const adjacent = [i - width, i + width];
      if (x > 0) adjacent.push(i - 1);
      if (x < width - 1) adjacent.push(i + 1);
      for (const n of adjacent) if (n >= 0 && n < size && connected[n]) { connected[n] = 0; queue[tail++] = n; }
    }
    if (pixels.length >= Math.max(8, size * 0.003)) islands.push({ pixels, left, top, right, bottom });
  }
  if (!islands.length || islands.length > 10 || (transparent && islands.length === 1)) return [];
  const masks = [];
  for (const island of islands) {
    const { pixels, left, right, top, bottom } = island;
    const w = right - left + 1, h = bottom - top + 1;
    const mask = Buffer.alloc(w * h);
    for (const p of pixels) mask[(Math.floor(p / width) - top) * w + p % width - left] = 255;
    const vertical = (top + bottom) / (2 * height) < 0.5 ? 'upper' : 'lower';
    const horizontal = (left + right) / (2 * width) < 0.5 ? 'left' : 'right';
    masks.push({
      name: 'Graphic ' + (masks.length + 1) + ' (' + vertical + ' ' + horizontal + ')', group: 'Graphics',
      top: top / height, left: left / width, right: (right + 1) / width, bottom: (bottom + 1) / height,
      mask: await sharp(mask, { raw: { width: w, height: h, channels: 1 } }).png().toBuffer(),
    });
  }
  return masks;
}
