import assert from 'node:assert/strict';
import { artworkResponse } from '../src/lib/objectLayers/artworkResponse.mjs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import sharp from 'sharp';
import { generateNanoBananaLayers, NANO_BANANA_LAYER_MODEL, NANO_BANANA_REFERENCE_MAX_BYTES, nativeArtworkParts, prepareNanoBananaReference } from '../src/lib/objectLayers/nanoBananaLayers.mjs';
import { BACKGROUND_DESIGN, layerError, needsRecoveredDesignUpgrade, rasterChoices, SEPARATE_ART_TOOL } from '../src/lib/objectLayers/review.mjs';
import { normalizeSource, readRaster } from '../src/lib/objectLayers/raster.mjs';
import { openJobStore } from '../src/lib/objectLayers/store.mjs';
import { getSeparateArtSettings } from '../src/lib/objectLayers/settings.mjs';

const route = (await readFile(new URL('../src/app/api/object-layers/route.js', import.meta.url), 'utf8'))
  .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');

test('the project workspace reports the configured Separate Art credit cost', async () => {
  const source = (await readFile(new URL('../src/app/api/workspace-project/route.js', import.meta.url), 'utf8'))
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  for (const [provider, cost] of [['vela', 0], ['nano-banana', 24]]) {
    const getProject = vm.runInNewContext(source + '\nGET', {
      URL, NextResponse: Response, pilotEnabled: true,
      getSeparateArtSettings: () => getSeparateArtSettings(provider),
      authenticateRequest: () => ({ user: { id: 'designer' } }),
      getProjectAccess: () => ({ project: { id: 'art' }, access: 'owner' }),
      adobeDownloadUrl: () => null, projectExpiresAt: () => null,
    });
    const response = await getProject(new Request('http://localhost/api/workspace-project?id=art'));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).separateArtCreditCost, cost);
  }
});

const png = (art, width = 100, height = 160) => sharp(Buffer.from(
  '<svg width="' + width + '" height="' + height + '" xmlns="http://www.w3.org/2000/svg">' + art + '</svg>'
)).png().toBuffer();

test('a Workspace upload opens directly in Separate Art and reopens its saved draft', async t => {
  const store = openJobStore(':memory:');
  t.after(() => store.close());
  const source = await png('<circle cx="40" cy="40" r="30" fill="#fff"/>');
  const user = { id: 'designer' };
  const imageUrl = 'https://storage.example.test/users/designer/artwork.png';
  let project;
  const uploadRoute = (await readFile(new URL('../src/app/api/upload/route.js', import.meta.url), 'utf8'))
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  const upload = vm.runInNewContext(uploadRoute + '\nPOST', {
    URL, NextResponse: Response, pilotEnabled: true, SEPARATE_ART_TOOL, enforceRateLimit: async () => ({ success: true }),
    authenticateRequest: () => ({ user }), universalUnavailableResponse: () => null,
    normalizeUserImageUrl: url => url, isAllowedStorageUrl: url => url === imageUrl,
    adminSupabase: { from: () => ({ insert: ([record]) => {
      project = { id: 'new-project', ...record };
      return { select: () => ({ single: () => ({ data: { id: project.id } }) }) };
    } }) },
  });
  const created = await upload(new Request('http://localhost/api/upload', {
    method: 'POST', body: JSON.stringify({ imageUrl, traceType: SEPARATE_ART_TOOL, projectName: 'Artwork' }),
  }));
  assert.equal(created.status, 200);
  assert.equal((await created.json()).projectId, project.id);
  assert.equal(project.user_id, user.id);

  const handlers = vm.runInNewContext(route + '\n({ GET, POST })', {
    artworkResponse,
    sharp, Response, layerError, rasterChoices, normalizeSource, NANO_BANANA_LAYER_MODEL,
    getSeparateArtSettings: () => getSeparateArtSettings('nano-banana'),
    process: { env: {} }, projectExpiresAt: () => new Date(Date.now() + 60000),
    objectProject: request => ({ project, user, params: new URL(request.url).searchParams }),
    jobStore: () => store, enforceRateLimit: () => ({ success: true }), errorResponse: error => { throw error; },
    DEFAULT_MAX_UPSCALED_IMAGE_BYTES: 48 * 1024 * 1024,
    isOwnedStorageUrl: (url, scope) => url === imageUrl && scope.userId === user.id,
    fetchStoredAsset: () => ({ buffer: source, response: { ok: true } }),
  });
  const url = 'http://localhost/api/object-layers?project=' + project.id;
  const open = async () => (await handlers.GET(new Request(url))).json();
  const initial = await open();
  assert.equal(initial.standalone, true);
  assert.equal(initial.separationVelaPro, true);
  assert.equal(initial.separationCreditCost, 24);
  assert.deepEqual(initial.sources.map(({ key }) => key), ['original']);
  assert.deepEqual(initial.jobs, []);
  const result = await handlers.POST(new Request(url + '&action=prepare&layout=original&source=original', { method: 'POST' }));
  const draft = await result.json();
  assert.equal(draft.state, 'prepared');
  assert.deepEqual([draft.width, draft.height], [100, 160]);
  assert.deepEqual((await readRaster(store.source(project.id, draft.id))).data, (await readRaster(source)).data);
  assert.equal((await open()).jobs[0].id, draft.id);
});

test('Separate Art checks credit balance, charges once after validation, and resumes downloads and billing', async t => {
  const store = openJobStore(':memory:');
  t.after(() => store.close());
  const source = await png('<rect width="200" height="320" fill="#152777"/>', 200, 320);
  const images = await Promise.all([
    png('<rect width="100" height="16" fill="#fff"/>'),
    png('<rect x="25" y="125" width="75" height="35" fill="#fc3"/>'),
    png('<circle cx="50" cy="80" r="17" fill="#fff"/>'),
    png('<rect width="100" height="160" fill="#152777"/>'),
  ]);
  const project = { id: 'art', name: 'Artwork', upscaled_image_url: 'https://example.invalid/image.png' };
  const expires = Date.now() + 300_000;
  const old = store.prepare(project.id, 'Upscaled artwork', source, 200, 320, expires, 'old-vela-sunburst');
  await store.finishObjectFrame(project.id, old.id, store.claim(project.id, old.id), [
    { name: 'Base', id: 0, group: '', width: 200, height: 320, left: 0, top: 0, image: source, originalLayout: true },
  ]);
  const pending = [];
  let submissions = 0, downloads = 0, outage = true;
  let credits = 12, billingCalls = 0, actualDebits = 0;
  const paid = new Map();
  const fal = {
    storage: { upload: async file => {
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), source);
      return 'https://v3.fal.media/example/source.png';
    } },
    queue: {
      status: async (model, { requestId }) => {
        assert.equal(model, NANO_BANANA_LAYER_MODEL);
        assert.equal(requestId, 'fal-test-request');
        return { status: 'COMPLETED' };
      },
      result: async () => ({ data: { layers: images.map((_, index) => ({ url: String(index) })) } }),
    },
  };
  const handlers = vm.runInNewContext(route + '\n({ GET, POST })', {
    artworkResponse,
    sharp, Response, layerError, rasterChoices, NANO_BANANA_LAYER_MODEL,
    getSeparateArtSettings: () => getSeparateArtSettings('nano-banana'),
    process: { env: { FAL_KEY: 'mock-key' } }, projectExpiresAt: () => new Date(expires),
    objectProject: request => ({ project, user: { id: 'designer' }, params: new URL(request.url).searchParams }),
    jobStore: () => store, enforceRateLimit: () => ({ success: true }),
    after: task => pending.push(task), errorResponse: error => { throw error; },
    adminSupabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { credits } }) }) }) }) },
    chargeCreditsVerified: async ({ amount, idempotencyKey, userId, projectId }) => {
      billingCalls++;
      assert.equal(amount, 24);
      assert.equal(userId, 'designer');
      assert.equal(projectId, project.id);
      if (!paid.has(idempotencyKey)) {
        assert.ok(credits >= amount);
        actualDebits++;
        credits -= amount;
        paid.set(idempotencyKey, { transactionId: 'charge-1' });
        throw new Error('the ledger applied the charge but the response was lost');
      }
      return paid.get(idempotencyKey);
    },
    markCreditTransaction: async input => assert.deepEqual({ ...input }, { transactionId: 'charge-1', status: 'succeeded' }),
    generateNanoBananaLayers: options => generateNanoBananaLayers({ ...options, fal,
      fetchImpl: async (url, init) => {
        submissions++;
        assert.equal(url, 'https://queue.fal.run/' + NANO_BANANA_LAYER_MODEL);
        assert.equal(init.method, 'POST');
        const { resolution, num_layers, prompt } = JSON.parse(init.body);
        assert.equal(resolution, '1K');
        assert.equal(num_layers, 6);
        assert.match(prompt, /Use only the supplied artwork/);
        return Response.json({ request_id: 'fal-test-request' });
      },
      fetchLayer: async ({ url }) => {
        downloads++;
        if (outage) throw new Error('temporary download outage');
        return images[Number(url)];
      },
    }),
  });
  const call = async (method, query) => (await handlers[method](new Request(
    'http://localhost/api/object-layers?' + new URLSearchParams(query), { method }
  ))).json();
  const draft = await call('POST', { action: 'object-frame', job: old.id, generate: '1' });
  assert.notEqual(draft.id, old.id);
  assert.equal(draft.model, NANO_BANANA_LAYER_MODEL);
  const separate = () => call('POST', { action: 'separate', job: draft.id });
  assert.equal((await separate()).code, 'INSUFFICIENT_CREDITS');
  assert.equal(pending.length, 0);
  assert.equal(submissions, 0);
  credits = 48;
  await Promise.all([separate(), separate()]);
  assert.equal(pending.length, 1);
  await pending.shift()();
  assert.equal(store.get(project.id, draft.id).state, 'failed');
  assert.equal(billingCalls, 0);

  outage = false;
  await separate();
  await pending.shift()();
  assert.equal(store.get(project.id, draft.id).awaitingPayment, true);
  assert.throws(() => store.assets(project.id, draft.id), /Finish separating/);
  const downloadedCount = downloads;
  await separate();
  await pending.shift()();
  const { job, parts } = store.assets(project.id, draft.id);
  assert.equal(submissions, 1);
  assert.equal(downloads, downloadedCount);
  assert.equal(credits, 24);
  assert.equal(actualDebits, 1);
  assert.equal(billingCalls, 2);
  await separate();
  assert.equal(billingCalls, 2);
  assert.equal(job.state, 'ready');
  assert.equal(job.width, 100);
  assert.equal(job.height, 160);
  assert.equal(needsRecoveredDesignUpgrade(job), false);
  assert.deepEqual(parts.map(part => part.group), ['', BACKGROUND_DESIGN, BACKGROUND_DESIGN, 'Artwork objects']);
  assert.deepEqual(parts.map(part => part.image), [images[3], ...images.slice(0, 3)]);
  assert.deepEqual(parts.map(part => [part.left, part.top]), [[0, 0], [0, 0], [0, 0], [0, 0]]);
  assert.equal(store.get(project.id, old.id).state, 'ready');
  assert.equal((await call('GET', {})).jobs.length, 2);
  assert.equal((await call('GET', {})).separationCreditCost, 24);
  const [entry] = await call('GET', { job: draft.id, view: 'generation-log' });
  assert.equal(entry.response.status, 'layers_received');
  assert.equal(entry.request.resumedRequest, 'fal-test-request');
  assert.ok(!entry.hasSheet);
});

test('rejects duplicate layers and misaligned canvases', async () => {
  const base = await png('<rect width="100" height="160" fill="#152777"/>');
  const mark = await png('<circle cx="40" cy="40" r="15" fill="#fff"/>');
  const resized = await png('<circle cx="45" cy="40" r="15" fill="#fff"/>', 101);
  await assert.rejects(nativeArtworkParts([base, mark, mark]), /repeated an artwork layer/);
  await assert.rejects(nativeArtworkParts([base, mark, resized]), /single aligned base/);
});

test('compresses an oversized HD reference before uploading and records a useful provider rejection', async t => {
  const store = openJobStore(':memory:');
  t.after(() => store.close());
  const width = 2500, height = 3000;
  const source = await sharp({ create: { width, height, channels: 3, background: '#ba1768' } })
    .png({ compressionLevel: 0 }).toBuffer();
  assert.ok(source.length > NANO_BANANA_REFERENCE_MAX_BYTES);
  const reference = await prepareNanoBananaReference(source);
  assert.equal(reference.mime, 'image/webp');
  assert.ok(reference.image.length < NANO_BANANA_REFERENCE_MAX_BYTES);
  const meta = await sharp(reference.image).metadata();
  assert.deepEqual([meta.width, meta.height], [width, height]);
  assert.deepEqual(await sharp(reference.image).raw().toBuffer(), await sharp(source).raw().toBuffer());

  const projectId = 'oversized-art';
  const job = store.prepare(projectId, 'Upscaled artwork', source, width, height, Date.now() + 60_000, NANO_BANANA_LAYER_MODEL);
  const token = store.claim(projectId, job.id);
  await assert.rejects(generateNanoBananaLayers({ projectId, job, store, token, apiKey: 'mock-key',
    fal: {
      storage: { upload: async file => {
        assert.equal(file.type, 'image/webp');
        assert.deepEqual(Buffer.from(await file.arrayBuffer()), reference.image);
        return 'https://v3.fal.media/example/reference.webp';
      } },
      queue: {
        status: async () => ({ status: 'COMPLETED' }),
        result: async () => { throw Object.assign(new Error(''), { status: 422,
          body: { detail: 'File size exceeds the maximum allowed size of 20971520 bytes.' } }); },
      },
    },
    fetchImpl: async () => Response.json({ request_id: 'test-size-error' }),
  }), /exceeded 20 MiB/);
  const [entry] = store.generationLog(projectId, job.id);
  assert.equal(entry.response.httpStatus, 422);
  assert.equal(entry.request.inputs[0].bytes, reference.image.length);
  assert.equal(store.hasStagedNativeLayers(projectId, job.id), false);
  assert.deepEqual(store.source(projectId, job.id), source);
});
