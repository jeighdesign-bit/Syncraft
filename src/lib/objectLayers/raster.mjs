import sharp from 'sharp';
import { MAX_PIXELS, layerError } from './review.mjs';

export async function normalizeSource(input, { savedUpscale = false } = {}) {
  // Saved 4× extraction results can exceed the layer editor's working pixel budget.
  const decoder = sharp(input, { limitInputPixels: savedUpscale ? MAX_PIXELS * 16 : MAX_PIXELS, failOn: 'error' });
  const meta = await decoder.metadata();
  const { width, height } = meta.autoOrient;
  if (!['png', 'jpeg', 'webp', 'avif'].includes(meta.format) || (meta.pages || 1) > 1 ||
      (!savedUpscale && Math.max(width, height) > 8192)) {
    throw layerError('Choose a single flat PNG, JPEG, WebP or AVIF within 16 megapixels.');
  }
  const image = decoder.autoOrient();
  if (savedUpscale) {
    const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (width * height)), 8192 / Math.max(width, height));
    if (scale < 1) image.resize({
      width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)),
      fit: 'inside', withoutEnlargement: true,
    });
  }
  return image.toColourspace('srgb').ensureAlpha().png().toBuffer();
}

export async function readRaster(png) {
  const { data, info } = await sharp(png, { limitInputPixels: MAX_PIXELS }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

function edgeConfidence(mask, width, height, x, y, source, offset, stride, step) {
  const center = mask[y * width + x];
  if (center < 32 || center > 224) return center;
  let sum = center, weights = 1;
  for (const [dx, dy] of [[-step, 0], [step, 0], [0, -step], [0, step]]) {
    if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
    const neighbour = offset + (dy * stride + dx) * 4;
    const distance = Math.abs(source[offset] - source[neighbour]) + Math.abs(source[offset + 1] - source[neighbour + 1])
      + Math.abs(source[offset + 2] - source[neighbour + 2]);
    const weight = 1 / (1 + distance / 24);
    sum += mask[(y + dy) * width + x + dx] * weight;
    weights += weight;
  }
  return sum / weights;
}

// Each visible source pixel belongs to exactly one layer. This avoids a second
// copy beneath movable objects and retains the source alpha, including at edges.
export async function separateRaster(raster, candidates) {
  const { width, height, data } = raster;
  const owners = Buffer.alloc(width * height);
  const confidence = Buffer.alloc(owners.length);
  const objects = [{ id: 0, name: 'Base artwork', group: 'Background' }];
  const step = Math.max(1, Math.round(Math.max(width, height) / 512));
  for (const candidate of candidates) {
    const left = Math.floor(candidate.left * width), top = Math.floor(candidate.top * height);
    const w = Math.ceil(candidate.right * width) - left, h = Math.ceil(candidate.bottom * height) - top;
    if (!w || !h) continue;
    let mask;
    try {
      mask = await sharp(candidate.mask, { limitInputPixels: 4_000_000 }).removeAlpha().greyscale()
        .resize(w, h, { fit: 'fill' }).raw().toBuffer();
    } catch { continue; }
    const id = objects.length;
    objects.push({ id, name: candidate.name, group: candidate.group });
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = (top + y) * width + left + x;
        if (!data[p * 4 + 3]) continue;
        const score = Math.round(edgeConfidence(mask, w, h, x, y, data, p * 4, width, step));
        if (score >= 128 && score >= confidence[p]) {
          owners[p] = id;
          confidence[p] = score;
        }
      }
    }
  }
  const counts = new Uint32Array(objects.length);
  for (let p = 0; p < owners.length; p++) if (data[p * 4 + 3]) counts[owners[p]]++;
  const minimum = Math.max(4, Math.floor(owners.length / 100000));
  for (let p = 0; p < owners.length; p++) {
    if (owners[p] && counts[owners[p]] < minimum) { owners[p] = 0; counts[0]++; }
  }
  const visible = objects.filter(({ id }) => id === 0 ? counts[0] > 0 : counts[id] >= minimum);
  if (visible.length < 2) throw layerError('No useful independent objects were found in this artwork.');
  return { owners, objects: visible };
}

export function encodeOwners(owners, width, height) {
  return sharp(owners, { raw: { width, height, channels: 1 } }).toColourspace('b-w').png().toBuffer();
}

export async function readOwners(png) {
  return sharp(png, { limitInputPixels: MAX_PIXELS }).greyscale().raw().toBuffer();
}

// Estimate flat color under occlusions from nearby visible base artwork.
// The fill stays on its own layer and only covers originally opaque pixels.
export async function estimateBackdrop({ data, width, height }, owners) {
  const scale = Math.max(1, Math.ceil(Math.max(width, height) / 192));
  const w = Math.ceil(width / scale), h = Math.ceil(height / scale);
  const cells = w * h, samples = new Uint32Array(cells);
  const sums = new Uint32Array(cells * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (owners[p] || data[p * 4 + 3] < 250) continue;
      const cell = Math.floor(y / scale) * w + Math.floor(x / scale);
      samples[cell]++;
      for (let k = 0; k < 3; k++) sums[cell * 3 + k] += data[p * 4 + k];
    }
  }
  const rgb = Buffer.alloc(cells * 3), queue = new Uint32Array(cells);
  let tail = 0;
  for (let i = 0; i < cells; i++) {
    if (!samples[i]) continue;
    queue[tail++] = i;
    for (let k = 0; k < 3; k++) rgb[i * 3 + k] = Math.round(sums[i * 3 + k] / samples[i]);
  }
  if (!tail) return null;
  for (let head = 0; head < tail; head++) {
    const cell = queue[head];
    const next = [cell - w, cell + w];
    if (cell % w) next.push(cell - 1);
    if (cell % w < w - 1) next.push(cell + 1);
    for (const n of next) {
      if (n < 0 || n >= cells || samples[n]) continue;
      samples[n] = 1;
      rgb.copy(rgb, n * 3, cell * 3, cell * 3 + 3);
      queue[tail++] = n;
    }
  }
  return sharp(rgb, { raw: { width: w, height: h, channels: 3 } }).blur(1.2).png().toBuffer();
}

export async function previewImages(source, owners, width, height, backdrop) {
  const ratio = Math.min(1, 1024 / Math.max(width, height));
  const w = Math.max(1, Math.round(width * ratio)), h = Math.max(1, Math.round(height * ratio));
  // Sample in the same coordinate system for both the color and ownership
  // planes. Independent alpha resampling can create seams between cutouts.
  const options = { fit: 'fill', kernel: 'nearest' };
  const encode = async pipeline => 'data:image/png;base64,' + (await pipeline.png().toBuffer()).toString('base64');
  const color = await encode(sharp(source).resize(w, h, options));
  const index = await encode(sharp(owners, { raw: { width, height, channels: 1 } }).resize(w, h, options).toColourspace('b-w'));
  return { width: w, height: h, color, index, backdrop: backdrop ? await encode(sharp(backdrop).resize(w, h, { fit: 'fill' })) : null };
}
