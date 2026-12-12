import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import sharp from 'sharp';
import { ESRGAN_ENDPOINT, esrganUpscaleInput } from '../src/lib/esrganUpscale.mjs';
import { RECRAFT_VECTORIZER } from '../src/lib/recraftVectorizer.mjs';

const sourceUrl = 'https://storage.test/source.png';
const resultUrl = 'https://provider.test/upscaled.png';
const image = (size) => sharp({
  create: { width: size, height: size, channels: 4, background: { r: 120, g: 60, b: 80, alpha: 0.5 } },
}).png().toBuffer();

async function loadHandler(path, name, stubs) {
  const source = (await readFile(new URL(path, import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?;\r?\n/gm, '')
    .replace(/^export /gm, '')
    .replace(/await import\("@fal-ai\/client"\)/g, 'modules.fal')
    .replace(/await import\('sharp'\)/g, 'modules.sharp');
  return vm.runInNewContext(source + '\n' + name, {
    AbortSignal, Blob, File, FormData, Response, URL,
    console: { log() {}, warn() {}, error() {} },
    NextResponse: Response,
    ESRGAN_ENDPOINT, esrganUpscaleInput, RECRAFT_VECTORIZER,
    process: { env: { FAL_KEY: 'test-only', RECRAFT_API_TOKEN: 'test-only' } },
    getAllowedStorageHosts: () => ['storage.test'],
    getAllowedProviderHosts: () => ['provider.test'],
    DEFAULT_MAX_UPSCALED_IMAGE_BYTES: 96 * 1024 * 1024,
    ...stubs,
  });
}

function checkRequest(endpoint, input, imageUrl, scale) {
  assert.equal(endpoint, 'fal-ai/esrgan');
  assert.deepEqual(input, { image_url: imageUrl, scale, model: 'RealESRGAN_x4plus', output_format: 'png' });
}

test('Image Upscaler sends ESRGAN and saves the expected 4x transparent image', async () => {
  const source = await image(8), result = await image(16);
  const requests = [], usage = [], saves = [];
  const query = {
    update(data) { saves.push(data); return this; },
    eq() { return this; },
    or() { return this; },
    select() { return { data: [{ id: 'project' }] }; },
  };
  const POST = await loadHandler('../src/app/api/upscale/route.js', 'POST', {
    sharp,
    modules: { fal: { fal: { subscribe: async (...request) => {
      requests.push(request);
      return { requestId: 'upscale-request', data: { image: { url: resultUrl } } };
    } } } },
    adminSupabase: { auth: { getUser: async () => ({ data: { user: { id: 'designer' } } }) }, from: () => query },
    getProjectAccess: async () => ({ project: { trace_type: 'upscale', original_image_url: sourceUrl } }),
    PROJECT_ACCESS: { EDIT: 'edit' },
    enforceRateLimit: async () => ({ success: true }),
    isOwnedStorageUrl: () => true,
    validateUrlForSSRF: async () => true,
    fetchWithSSRFProtection: async url => ({ response: { ok: true }, buffer: url === sourceUrl ? source : result }),
    CREDIT_COST: { upscale: 12 },
    chargeCreditsVerified: async () => ({ transactionId: 'charge' }),
    recordProviderUsage: async receipt => usage.push(receipt),
    markCreditTransaction: async () => {},
    uploadToR2: async (buffer, _path, mime) => {
      assert.equal(mime, 'image/png');
      const { width, height, hasAlpha } = await sharp(buffer).metadata();
      assert.deepEqual([width, height, hasAlpha], [32, 32, true]);
      return 'https://storage.test/durable.png';
    },
  });
  const response = await POST(new Request('https://app.test/api/upscale', {
    method: 'POST', headers: { authorization: 'Bearer test' }, body: JSON.stringify({ projectId: 'project' }),
  }));
  assert.equal(response.status, 200);
  assert.equal(requests.length, 1);
  checkRequest(requests[0][0], requests[0][1].input, sourceUrl, 2);
  assert.equal(usage[0].endpoint, 'fal-ai/esrgan');
  assert.equal(saves.at(-1).generated_image_url, 'https://storage.test/durable.png');
});

test('Separate Art submits its layer upscale to ESRGAN with a 2x output', async () => {
  const calls = [];
  const run = await loadHandler('../src/lib/objectLayers/layerToolProvider.js', 'runLayerToolProvider', {
    ARTWORK_EDIT_MODEL: 'test-edit',
    createFalClient: () => ({
      storage: { upload: async () => sourceUrl },
      queue: {
        status: async endpoint => { calls.push(endpoint); return { status: 'COMPLETED' }; },
        result: async endpoint => { calls.push(endpoint); return { data: { image: { url: resultUrl } } }; },
      },
    }),
    fetch: async (url, options) => {
      assert.equal(url, 'https://queue.fal.run/fal-ai/esrgan');
      checkRequest(new URL(url).pathname.slice(1), JSON.parse(options.body), sourceUrl, 2);
      return Response.json({ request_id: 'layer-request' });
    },
    fetchWithSSRFProtection: async url => {
      assert.equal(url, resultUrl);
      return { response: { ok: true }, buffer: await image(16) };
    },
  });
  const { receipt } = await run('upscale', await image(8), '');
  assert.deepEqual(calls, ['fal-ai/esrgan', 'fal-ai/esrgan']);
  assert.equal(receipt.endpoint, 'fal-ai/esrgan');
  assert.equal(receipt.providerRequestId, 'layer-request');
});

test('B2B vector generation uses ESRGAN and the standard Recraft vectorizer', async () => {
  const calls = [];
  const POST = await loadHandler('../src/app/api/v1/generate/route.js', 'POST', {
    modules: { sharp: { default: sharp }, fal: { fal: { subscribe: async (endpoint, options) => {
      calls.push({ endpoint, ...options });
      return calls.length === 1
        ? { data: { images: [{ url: sourceUrl }] } }
        : { data: { image: { url: resultUrl } } };
    } } } },
    buildGarmentExtractionPrompt: () => 'extract pattern',
    buildGarmentExtractionInput: () => ({}),
    buildGarmentExtractionSystemPrompt: () => 'system prompt',
    universalUnavailableResponse: () => null,
    validateApiKey: async () => ({ isValid: true, company: { id: 'company', name: 'Company' } }),
    enforceRateLimit: async () => ({ success: true }),
    reserveGeneration: async ({ cost }) => {
      assert.equal(cost, 40);
      return { status: 'reserved', id: 'receipt' };
    },
    settleGeneration: async (id, url, providerCost) => {
      assert.equal(id, 'receipt');
      assert.equal(url, 'https://provider.test/result.svg');
      assert.equal(providerCost, 0.164);
    },
    fetchWithSSRFProtection: async url => {
      assert.equal(url, resultUrl);
      return { response: { ok: true }, buffer: await image(16) };
    },
    fetchWithRetry: async (url, options) => {
      assert.equal(url, 'https://external.api.recraft.ai/v1/images/vectorize');
      assert.equal(options.body.get('version'), 'v1');
      return Response.json({ image: { url: 'https://provider.test/result.svg' } });
    },
  });
  const response = await POST(new Request('https://app.test/api/v1/generate', {
    method: 'POST', headers: { authorization: 'Bearer test' }, body: JSON.stringify({ image_url: sourceUrl }),
  }));
  assert.equal(response.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].endpoint, 'google/nano-banana-2.1/edit');
  checkRequest(calls[1].endpoint, calls[1].input, sourceUrl, 4);
});
