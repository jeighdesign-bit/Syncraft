import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { cropPixels, eraseMask } from '../src/lib/adobe/media.mjs';
import { adobeDownloadUrl } from '../src/lib/adobe/config.mjs';
import plugin from '../plugins/photoshop/api.js';
import pipeline from '../plugins/photoshop/pipeline.js';

test('Adobe public download is gated and accepts a valid HTTPS installer', () => {
  const env = { SYNCRAFT_PHOTOSHOP_CCX_URL: 'https://example.test/syncraft.ccx' };
  assert.equal(adobeDownloadUrl(env), null);
  env.SYNCRAFT_ADOBE_PLUGINS = 'true';
  assert.equal(adobeDownloadUrl(env), env.SYNCRAFT_PHOTOSHOP_CCX_URL);
  for (const invalid of ['http://example.test/test.ccx', 'https://user@example.test/test.ccx', 'https://example.test/test.zip']) {
    assert.equal(adobeDownloadUrl({ ...env, SYNCRAFT_PHOTOSHOP_CCX_URL: invalid }), null);
  }
});

test('crop geometry uses original dimensions and rejects out-of-bounds or degenerate boxes', () => {
  assert.deepEqual(cropPixels({ left: .25, top: .1, right: .75, bottom: 1 }, 4000, 2500),
    { left: 1000, top: 250, width: 2000, height: 2250 });
  assert.equal(cropPixels({ left: 0, top: 0, right: 1.01, bottom: 1 }, 400, 300), null);
  assert.equal(cropPixels({ left: .95, top: 0, right: .1, bottom: 1 }, 400, 300), null);
});

test('erase masks clear pixels without damaging unselected artwork', async () => {
  const mask = eraseMask([{ size: .2, points: [[.2, .5], [.8, .5]] }], 40, 40);
  assert.equal(eraseMask([{ size: .2, points: [[1.1, 0]] }], 40, 40), null);
  const bytes = await sharp({ create: { width: 40, height: 40, channels: 4, background: '#f00' } })
    .composite([{ input: Buffer.from(mask), blend: 'dest-out' }]).raw().toBuffer();
  assert.equal(bytes[(20 * 40 + 20) * 4 + 3], 0);
  assert.equal(bytes[3], 255);
});

test('panel uploads binary bytes without forwarding its session to storage', async () => {
  const requests = [];
  const model = plugin.client(() => 'desktop-token', async (url, options) => {
    requests.push({ url, options });
    return options.method === 'PUT' ? new Response(null, { status: 200 })
      : Response.json({ uploadUrl: 'https://account.r2.cloudflarestorage.com/bucket/object', publicUrl: 'https://media.example.test/object' });
  });
  const bytes = Uint8Array.from([1, 2, 3]).buffer;
  assert.equal(await model.upload({ name: 'image.png', type: 'image/png', bytes }), 'https://media.example.test/object');
  assert.equal(requests[0].options.headers.Authorization, 'Bearer desktop-token');
  assert.equal(requests[1].options.headers.Authorization, undefined);
  assert.equal(requests[1].options.body, bytes);
  assert.equal(plugin.imageData(bytes), 'data:image/png;base64,AQID');
});

test('upscale resumes saved output without requesting another paid generation', async () => {
  const actions = [];
  await pipeline.finishUpscale(async action => {
    actions.push(action);
    return { status: action === 'start' ? 'ready' : 'succeeded' };
  });
  assert.deepEqual(actions, ['start', 'save']);
});
