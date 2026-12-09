import sharp from 'sharp';
import { responseToLimitedBuffer, fetchWithSSRFProtection, getAllowedProviderHosts } from '../ssrf.js';
import { layerError } from './review.mjs';

export async function decompositionMasks(source, send = fetch) {
  if (!process.env.FAL_KEY) throw layerError('The decomposition service needs a fal key.', 503);
  const original = await sharp(source).metadata();
  const preview = await sharp(source).resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
  const signal = AbortSignal.timeout(105_000);
  const response = await send('https://fal.run/fal-ai/qwen-image-layered', {
    method: 'POST', signal,
    headers: { Authorization: 'Key ' + process.env.FAL_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ image_url: 'data:image/png;base64,' + preview.toString('base64'),
      output_format: 'png', num_layers: 5, sync_mode: true }),
  });
  if (!response.ok) throw layerError('The decomposition service returned HTTP ' + response.status + '.', 502);
  const result = JSON.parse((await responseToLimitedBuffer(response, 48 * 1024 * 1024)).toString('utf8'));
  if (!Array.isArray(result.images) || result.has_nsfw_concepts?.some(Boolean)) {
    throw layerError('The decomposition service did not return usable layers.');
  }
  const candidates = [];
  for (const image of result.images.slice(0, 8)) {
    let bytes;
    if (image.url?.startsWith('data:image/png;base64,')) bytes = Buffer.from(image.url.slice(22), 'base64');
    else {
      const { buffer } = await fetchWithSSRFProtection(image.url, {
        signal, allowedHosts: getAllowedProviderHosts(), allowedContentTypes: ['image/png'], maxBytes: 10 * 1024 * 1024,
      });
      bytes = buffer;
    }
    const layer = sharp(bytes, { limitInputPixels: 4_000_000 });
    const { width, height, hasAlpha } = await layer.metadata();
    if (!hasAlpha || Math.abs((width / height) / (original.width / original.height) - 1) > 0.04) continue;
    const alpha = await layer.extractChannel('alpha').raw().toBuffer();
    let count = 0, xmin = width, xmax = -1, ymin = height, ymax = -1;
    for (let p = 0; p < alpha.length; p++) {
      if (alpha[p] < 128) continue;
      const x = p % width, y = Math.floor(p / width);
      count++; xmin = Math.min(xmin, x); xmax = Math.max(xmax, x);
      ymin = Math.min(ymin, y); ymax = Math.max(ymax, y);
    }
    if (count < 4 || count > alpha.length * 0.96) continue;
    const mask = await sharp(alpha, { raw: { width, height, channels: 1 } })
      .extract({ left: xmin, top: ymin, width: xmax - xmin + 1, height: ymax - ymin + 1 }).png().toBuffer();
    const vertical = (ymin + ymax) / (2 * height) < 0.5 ? 'upper' : 'lower';
    const horizontal = (xmin + xmax) / (2 * width) < 0.5 ? 'left' : 'right';
    candidates.push({ name: 'Graphic ' + (candidates.length + 1) + ' (' + vertical + ' ' + horizontal + ')', group: 'Graphics',
      mask, left: xmin / width, top: ymin / height, right: (xmax + 1) / width, bottom: (ymax + 1) / height });
  }
  return candidates;
}
