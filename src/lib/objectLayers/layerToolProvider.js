import { setTimeout as wait } from 'node:timers/promises';
import { createFalClient } from '@fal-ai/client';
import { artworkEditInput, ARTWORK_EDIT_MODEL } from '@/lib/artworkEditService.mjs';
import { ESRGAN_ENDPOINT, esrganUpscaleInput } from '@/lib/esrganUpscale.mjs';
import { RECRAFT_VECTORIZER } from '@/lib/recraftVectorizer.mjs';
import { fetchWithSSRFProtection, getAllowedProviderHosts } from '@/lib/ssrf';

const endpoints = {
  background: 'fal-ai/birefnet',
  upscale: ESRGAN_ENDPOINT,
  edit: ARTWORK_EDIT_MODEL,
};

export async function runLayerToolProvider(key, image, prompt) {
  const signal = AbortSignal.timeout(210_000);
  let receipt, url;
  if (key === 'vectorize') {
    const endpoint = RECRAFT_VECTORIZER.endpoint;
    const token = process.env.RECRAFT_API_TOKEN || process.env.RECRAFT_API_KEY;
    if (!token) throw new Error('Recraft credentials are unavailable');
    const body = new FormData();
    body.append('file', new Blob([image], { type: 'image/png' }), 'layer.png');
    body.append('version', RECRAFT_VECTORIZER.version);
    const response = await fetch('https://external.api.recraft.ai/v1/' + endpoint, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token }, body, redirect: 'error', signal,
    });
    if (!response.ok) throw new Error('Recraft returned ' + response.status);
    const result = await response.json();
    url = result.image?.url;
    receipt = { provider: 'recraft', endpoint, estimatedCostUsd: RECRAFT_VECTORIZER.costUsd,
      providerRequestId: result.image?.image_id || result.id || response.headers.get('x-request-id') };
  } else {
    const endpoint = endpoints[key], credentials = process.env.FAL_KEY;
    if (!credentials) throw new Error('fal credentials are unavailable');
    const fal = createFalClient({ credentials });
    const image_url = await fal.storage.upload(new File([image], 'layer.png', { type: 'image/png' }), { lifecycle: { expiresIn: '1d' } });
    const input = key === 'edit' ? artworkEditInput(image_url,
      'Only edit the selected object. Preserve its framing and transparent negative space. ' + prompt)
      : key === 'upscale' ? esrganUpscaleInput(image_url, 2) : { image_url };
    const submit = await fetch('https://queue.fal.run/' + endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
      headers: { Authorization: 'Key ' + credentials, 'Content-Type': 'application/json',
        'x-fal-object-lifecycle-preference': '{"expiration_duration_seconds":86400}' },
      body: JSON.stringify(input),
    });
    if (!submit.ok) throw new Error('fal returned ' + submit.status);
    const { request_id: requestId } = await submit.json();
    if (!/^[\w-]{1,150}$/.test(requestId ?? '')) throw new Error('fal did not confirm the request');
    const queued = { requestId, abortSignal: signal };
    while ((await fal.queue.status(endpoint, queued)).status !== 'COMPLETED') {
      await wait(1500, undefined, { signal });
    }
    const { data } = await fal.queue.result(endpoint, queued);
    url = data?.image?.url || data?.images?.[0]?.url;
    receipt = { provider: 'fal', endpoint, providerRequestId: requestId };
  }
  if (typeof url !== 'string') throw new Error('The provider returned no layer image');
  const { response, buffer } = await fetchWithSSRFProtection(url, {
    allowedHosts: getAllowedProviderHosts(), maxBytes: 16 * 1024 * 1024, signal, timeoutMs: 25_000,
  });
  if (!response.ok) throw new Error('Could not download the layer result');
  return { buffer, receipt };
}
