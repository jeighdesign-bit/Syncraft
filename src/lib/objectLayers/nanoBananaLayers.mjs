import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { createFalClient } from '@fal-ai/client';
import sharp from 'sharp';
import { fetchWithSSRFProtection, responseToLimitedBuffer } from '../ssrf.js';
import { BACKGROUND_DESIGN, layerError } from './review.mjs';

export const NANO_BANANA_LAYER_MODEL = 'gemini-nano-banana-3';
export const LEGACY_FAL_LAYER_MODEL = 'google/nano-banana-3/layer-decomposition';
const endpoint = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const settings = Object.freeze({ image_size: '1K', num_layers: 6, thinking_level: 'medium' });
const prompt = `Decompose the supplied flat artwork into 6 full-canvas, position-aligned editable PNG layers. Use only the supplied artwork to identify the content. Keep the original composition, canvas edges, exact lettering, colors, proportions, orientation, and stacking order.

Start with the clean foundational base. Reserve separate transparent layer slots for the largest visually distinct background ornaments, borders, or patterned fields before dividing the foreground. Where a border or motif has an obvious silhouette against the base and can move as a whole, put it on its own transparent layer. Keep each ornament's internal strokes, dots, gradients, and textures attached, and keep visually separate large ornaments independently editable. For a background with a continuous integrated pattern, preserve that pattern as one intact group. Reconstruct only the newly exposed base beneath removed artwork.

Use the remaining layers for meaningful foreground units. Keep a title lockup together with its closely attached banner, outlines, and accents. Keep an emblem, a standalone wordmark, or a connected illustration complete. Where overlapping elements would require guessing an internal boundary, preserve the coherent group. Use any available slots for other complete motifs or separate foreground elements. Preserve true white inside artwork and transparency outside its contours. Each visible object appears once. Return each layer at its original pixel coordinates on an identical full canvas so the stack reproduces the input.`;

const maxLayerPixels = 4_000_000;
const maxLayerBytes = 16 * 1024 * 1024;
// Leave room for base64 and JSON in the inline request.
export const NANO_BANANA_REFERENCE_MAX_BYTES = 14 * 1024 * 1024;

export async function prepareNanoBananaReference(source) {
  if (source.length <= NANO_BANANA_REFERENCE_MAX_BYTES) {
    return { image: source, mime: 'image/png', filename: 'flat-artwork.png' };
  }
  const lossless = await sharp(source).webp({ lossless: true }).toBuffer();
  if (lossless.length <= NANO_BANANA_REFERENCE_MAX_BYTES) {
    return { image: lossless, mime: 'image/webp', filename: 'flat-artwork.webp' };
  }
  // The model outputs at 1K. Keep the whole canvas and its aspect ratio when
  // even a lossless re-encode of the HD reference exceeds the upload limit.
  const image = await sharp(source).resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true })
    .png().toBuffer();
  if (image.length > NANO_BANANA_REFERENCE_MAX_BYTES) {
    throw layerError('Could not fit the artwork within the inline image limit.', 413);
  }
  return { image, mime: 'image/png', filename: 'flat-artwork.png' };
}

async function downloadLayer(layer, signal) {
  const { buffer } = await fetchWithSSRFProtection(layer.url, {
    allowedHosts: ['.fal.media'],
    allowedContentTypes: ['image/png', 'application/octet-stream'],
    maxBytes: maxLayerBytes, timeoutMs: 20_000, maxAttempts: 2, signal,
  });
  return buffer;
}

async function inspectLayer(image) {
  const png = sharp(image, { limitInputPixels: maxLayerPixels });
  const { format, width, height, pages = 1 } = await png.metadata();
  if (format !== 'png' || pages !== 1) throw layerError('Nano Banana returned an invalid layer image.', 422);
  const alpha = await png.ensureAlpha().extractChannel('alpha').raw().toBuffer();
  let left = width, top = height, right = -1, bottom = -1, opaque = 0;
  for (let i = 0; i < alpha.length; i++) {
    const value = alpha[i];
    if (value >= 250) opaque++;
    if (value < 32) continue;
    const x = i % width, y = Math.floor(i / width);
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  if (right < 0) throw layerError('Nano Banana returned an empty layer. Try separating the artwork again.', 422);
  const spansCanvas = right - left >= width * .55 || bottom - top >= height * .55;
  const reachesEdge = Math.min(left / width, top / height, (width - 1 - right) / width, (height - 1 - bottom) / height) <= .02;
  return { image, width, height, isBase: opaque / alpha.length >= .995, isTrim: spansCanvas && reachesEdge };
}

export async function nativeArtworkParts(images) {
  if (images.length < 3 || images.length > settings.num_layers) {
    throw layerError('Nano Banana returned an incomplete set of artwork layers. Try separating again.', 422);
  }
  if (new Set(images.map(image => createHash('sha256').update(image).digest('hex'))).size !== images.length) {
    throw layerError('Nano Banana repeated an artwork layer. Try separating again.', 422);
  }
  const layers = await Promise.all(images.map(inspectLayer));
  const bases = layers.filter(layer => layer.isBase);
  const [base] = bases;
  if (bases.length !== 1 || layers.some(layer => layer.width !== base.width || layer.height !== base.height)) {
    throw layerError('Nano Banana returned layers without a single aligned base. Try separating again.', 422);
  }
  let inBackground = true, trim = 0, object = 0;
  return [base, ...layers.filter(layer => layer !== base)].map(({ image, width, height, isTrim }, id) => {
    // Only group a leading run of edge artwork. The editor stacks the folder as
    // one unit, so grouping a later layer would change the provider's z-order.
    if (id && !isTrim) inBackground = false;
    const isBackground = id > 0 && inBackground;
    const name = id === 0 ? 'Base artwork' : isBackground ? 'Background element ' + ++trim : 'Artwork layer ' + ++object;
    return { id, name, group: isBackground ? BACKGROUND_DESIGN : id ? 'Artwork objects' : '',
      image, width, height, left: 0, top: 0,
      ...(id === 0 && { originalLayout: true, visibleDesignChecked: true, packedBackdropChecked: true }),
    };
  });
}

// Only retrieve paid requests submitted before the switch to Google.
async function resumeFalLayers(fal, requestId, signal, fetchLayer) {
  const queued = { requestId, abortSignal: signal };
  while ((await fal.queue.status(LEGACY_FAL_LAYER_MODEL, queued)).status !== 'COMPLETED') {
    await wait(1500, undefined, { signal });
  }
  const result = await fal.queue.result(LEGACY_FAL_LAYER_MODEL, queued);
  const layers = result.data?.layers;
  if (!Array.isArray(layers) || layers.length < 3 || layers.length > settings.num_layers ||
    layers.some(layer => typeof layer?.url !== 'string')) {
    throw layerError('Nano Banana did not return usable artwork layers.', 422);
  }
  return Promise.all(layers.map(layer => fetchLayer(layer, signal)));
}

function googleFailure(status) {
  if ([401, 403].includes(status)) return 'Check the Gemini API key and model access on the server.';
  if (status === 429) return 'Gemini is at its usage limit. Please try again later.';
  if (status === 400) return 'Gemini rejected the separation request. Check the artwork and server configuration.';
  return 'Gemini could not separate the artwork (' + status + '). Try again later.';
}

async function requestGoogleLayers(reference, apiKey, signal, fetchImpl) {
  // One stateless request. Never replay or switch providers on an ambiguous timeout.
  const response = await fetchImpl(endpoint, {
    method: 'POST', redirect: 'error', signal,
    headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json', 'Api-Revision': '2026-05-20' },
    body: JSON.stringify({
      model: NANO_BANANA_LAYER_MODEL, store: false,
      input: [
        { type: 'image', mime_type: reference.mime, data: reference.image.toString('base64') },
        { type: 'text', text: prompt },
      ],
      generation_config: { thinking_level: settings.thinking_level },
      // Let Gemini match the input aspect ratio and keep the base layer opaque.
      response_format: { type: 'image', image_size: settings.image_size, mime_type: 'image/png' },
    }),
  });
  if (!response.ok) throw layerError(googleFailure(response.status), response.status);
  const bytes = await responseToLimitedBuffer(response, 4 * Math.ceil(maxLayerBytes / 3) * settings.num_layers + 1024 * 1024);
  return JSON.parse(bytes.toString('utf8'));
}

function googleImages(result) {
  if (result.status !== 'completed' || !Array.isArray(result.steps)) {
    throw layerError('Gemini did not complete the layer separation.', 502);
  }
  const images = [];
  for (const step of result.steps) {
    if (step?.type !== 'model_output' || !Array.isArray(step.content)) continue;
    for (const part of step.content) {
      if (part?.type !== 'image') continue;
      if (images.length >= settings.num_layers || (part.mime_type && part.mime_type !== 'image/png') ||
        typeof part.data !== 'string' || !part.data || Buffer.byteLength(part.data, 'base64') > maxLayerBytes) {
        throw layerError('Gemini returned invalid artwork layers.', 422);
      }
      images.push(Buffer.from(part.data, 'base64'));
    }
  }
  return images;
}

export async function generateNanoBananaLayers({ store, projectId, job, token, apiKey,
  fal, fetchImpl = fetch, fetchLayer = downloadLayer }) {
  const legacy = job.model === LEGACY_FAL_LAYER_MODEL;
  const previous = legacy && (await store.generationLog(projectId, job.id)).find(entry => entry.response);
  const requestId = previous?.response?.requestId;
  if (legacy && (previous?.response?.status !== 'provider_pending' || !requestId)) {
    throw layerError('Could not find the previous separation request.', 409);
  }
  const reference = legacy ? null : await prepareNanoBananaReference(await store.source(projectId, job.id));
  await store.beginGeneration(projectId, job.id, token, legacy ? { ...previous.request, resumedRequest: requestId } : {
    provider: 'google', endpoint, model: NANO_BANANA_LAYER_MODEL, prompt, settings,
    inputs: [{ filename: reference.filename, mime: reference.mime, bytes: reference.image.length,
      sha256: createHash('sha256').update(reference.image).digest('hex') }],
  });

  const signal = AbortSignal.timeout(250_000);
  const details = legacy ? { requestId } : {};
  try {
    let images;
    if (legacy) {
      images = await resumeFalLayers(fal ?? createFalClient({ credentials: apiKey }), requestId, signal, fetchLayer);
    } else {
      const result = await requestGoogleLayers(reference, apiKey, signal, fetchImpl);
      const counters = ['total_input_tokens', 'total_output_tokens', 'total_thought_tokens', 'total_tokens'];
      details.usage = Object.fromEntries(counters.filter(key => Number.isSafeInteger(result.usage?.[key]))
        .map(key => [key, result.usage[key]]));
      const breakdown = result.usage?.output_tokens_by_modality;
      if (Array.isArray(breakdown)) {
        for (const item of breakdown) {
          if (['image', 'text'].includes(item?.modality) && Number.isSafeInteger(item.tokens)) {
            details.usage[item.modality + '_output_tokens'] = item.tokens;
          }
        }
      }
      images = googleImages(result);
    }
    await store.finishGeneration(job.id, token, { ...details, status: legacy ? 'provider_pending' : 'validating', stage: 'arranging' });
    const parts = await nativeArtworkParts(images);
    await store.stageNativeLayers(projectId, job.id, token, parts);
    await store.finishGeneration(job.id, token, { ...details, status: 'layers_received', layerCount: parts.length,
      width: parts[0].width, height: parts[0].height });
  } catch (error) {
    const retry = legacy && ![400, 404, 410, 413, 422].includes(error.status);
    const message = retry ? 'Could not finish loading the generated layers. Retry to resume the same request.'
      : !legacy && error.status ? error.message : 'Could not finish the separation. Please try again.';
    await store.finishGeneration(job.id, token, { ...details, status: retry ? 'provider_pending' : 'provider_error', message,
      httpStatus: error.status ?? null });
    throw layerError(message, 502);
  }
}
