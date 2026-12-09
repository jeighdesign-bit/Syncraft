import sharp from 'sharp';
import { assertSafeSvg } from '../svgSafety.mjs';
import { isLayerHidden, layerError } from './review.mjs';
import { MAX_LAYER_PIXELS } from './sheetOutput.mjs';
import { tintChroma, tintPixel } from './tint.mjs';

const INPUT_SIDE = 1536;
const OUTPUT_SIDE = 3072;
const imageOptions = { limitInputPixels: 25_000_000 };
const transparent = '#00000000';

async function imageInkBounds(image, frame) {
  const { data, info } = await sharp(image, imageOptions).resize(512, 512, { fit: 'inside', withoutEnlargement: true })
    .ensureAlpha().extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
  let left = info.width, top = info.height, right = -1, bottom = -1;
  for (let y = 0, i = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++, i++) {
      if (data[i] < 8) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = y;
    }
  }
  if (right < 0) return { left: frame.left, top: frame.top, width: frame.width, height: frame.height };
  const sx = frame.width / info.width, sy = frame.height / info.height;
  const x = Math.floor(left * sx), y = Math.floor(top * sy);
  return { left: frame.left + x, top: frame.top + y,
    width: Math.ceil((right + 1) * sx) - x, height: Math.ceil((bottom + 1) * sy) - y };
}

export async function visibleLayerInkBounds(store, project, job) {
  const visibleIds = new Set(job.review.filter(row => !isLayerHidden(row, job.review[0]?.designGroupHidden)).flatMap(row => row.ids));
  const measured = new Map();
  for (const part of job.objects) {
    if (!visibleIds.has(part.id) || part.inkBounds) continue;
    const image = Buffer.from(await store.layerImage(project, job.id, part.id));
    measured.set(part.id, await imageInkBounds(image, part));
  }
  return measured;
}

export async function selectedLayerImage(store, project, job, row) {
  const byId = new Map(job.objects.map(part => [part.id, part]));
  const parts = row.ids.map(id => byId.get(id));
  const left = Math.min(...parts.map(part => part.left));
  const top = Math.min(...parts.map(part => part.top));
  const width = Math.max(...parts.map(part => part.left + part.width)) - left;
  const height = Math.max(...parts.map(part => part.top + part.height)) - top;
  const existingPixels = job.review.reduce((total, item) => {
    const regions = item.ids.map(id => byId.get(id));
    return total + (Math.max(...regions.map(p => p.left + p.width)) - Math.min(...regions.map(p => p.left))) *
      (Math.max(...regions.map(p => p.top + p.height)) - Math.min(...regions.map(p => p.top)));
  }, 0);
  if (existingPixels + width * height > MAX_LAYER_PIXELS)
    throw layerError('Adding another copy of this layer would exceed the artwork size limit.', 413);

  const scale = Math.min(1, INPUT_SIDE / Math.max(width, height));
  const pixel = value => Math.round(value * scale);
  const overlays = [];
  for (const part of parts) {
    const x = part.left - left, y = part.top - top;
    const w = Math.max(1, pixel(x + part.width) - pixel(x));
    const h = Math.max(1, pixel(y + part.height) - pixel(y));
    const image = Buffer.from(await store.layerImage(project, job.id, part.id, true));
    overlays.push({
      input: await sharp(image, imageOptions).resize(w, h, { fit: 'fill' }).png().toBuffer(),
      left: Math.min(pixel(x), pixel(width) - w), top: Math.min(pixel(y), pixel(height) - h),
    });
  }
  const size = { width: Math.max(1, pixel(width)), height: Math.max(1, pixel(height)), channels: 4 };
  const rendered = overlays.length === 1 ? sharp(overlays[0].input) :
    sharp({ create: { ...size, background: transparent } }).composite(overlays);
  const rgba = await rendered.ensureAlpha().raw().toBuffer();
  const tint = tintChroma(row.tint);
  let hasTransparency = false, hasInk = false;
  for (let i = 0; i < rgba.length; i += 4) {
    hasTransparency ||= rgba[i + 3] !== 255;
    hasInk ||= rgba[i + 3] > 0;
    if (tint && rgba[i + 3]) tintPixel(rgba, i, tint);
  }
  if (!hasInk) throw layerError('The selected layer is empty.');

  return {
    bounds: { left, top, width, height }, hasTransparency, size,
    image: await sharp(rgba, { raw: size }).png().toBuffer(),
  };
}

export async function prepareLayerToolResult(key, source, output) {
  const { bounds, size } = source;
  const svg = key === 'vectorize' ? output : undefined;
  if (svg) {
    const markup = assertSafeSvg(svg.toString('utf8'));
    if (/<(?:image|use)\b|\bon\w+\s*=|@import|<\?xml-stylesheet/i.test(markup))
      throw new Error('Unsupported content in vector result');
  }
  const factor = ['vectorize', 'upscale', 'edit'].includes(key) ? 2 : 1;
  const width = Math.min(OUTPUT_SIDE, size.width * factor);
  const height = Math.min(OUTPUT_SIDE, size.height * factor);
  const fit = key === 'upscale' || key === 'background' ? 'fill' : 'contain';
  let image = await sharp(output, imageOptions).resize(width, height, { fit, background: transparent }).ensureAlpha().png().toBuffer();
  let stats = await sharp(image).stats();
  if (source.hasTransparency && stats.channels[3].min === 255 && ['upscale', 'edit'].includes(key)) {
    // Some raster providers return RGB. Restore the layer's existing alpha exactly
    // in its output frame so the result can still overlay the same composition.
    const [alpha, rgb] = await Promise.all([
      sharp(source.image).resize(width, height, { fit: 'fill' }).extractChannel('alpha').png().toBuffer(),
      sharp(image).removeAlpha().png().toBuffer(),
    ]);
    image = await sharp(rgb).joinChannel(alpha).png().toBuffer();
    stats = await sharp(image).stats();
  }
  if (!stats.channels[3].max || ((key === 'background' || (key === 'vectorize' && source.hasTransparency)) &&
      stats.channels[3].min === 255)) throw layerError('The tool could not return a usable transparent layer.', 422);
  const preview = await sharp(image).resize(bounds.width, bounds.height, { fit: 'fill' }).png().toBuffer();
  return { ...bounds, inkBounds: await imageInkBounds(preview, bounds), image: preview, detail: image, svg };
}
