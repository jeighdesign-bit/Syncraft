import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import sharp from 'sharp';
import { generateNanoBananaLayers, LEGACY_FAL_LAYER_MODEL, NANO_BANANA_LAYER_MODEL, NANO_BANANA_REFERENCE_MAX_BYTES, nativeArtworkParts, prepareNanoBananaReference } from '../src/lib/objectLayers/nanoBananaLayers.mjs';
import { BACKGROUND_DESIGN, layerError, needsRecoveredDesignUpgrade, rasterChoices, SEPARATE_ART_TOOL } from '../src/lib/objectLayers/review.mjs';
import { normalizeSource, readRaster } from '../src/lib/objectLayers/raster.mjs';
import { openJobStore } from '../src/lib/objectLayers/store.mjs';
import { getSeparateArtSettings } from '../src/lib/objectLayers/settings.mjs';

const route = (await readFile(new URL('../src/app/api/object-layers/route.js', import.meta.url), 'utf8'))
  .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');

test('the project workspace reports the configured Separate Art credit cost', async () => {
  const source = (await readFile(new URL('../src/app/api/workspace-project/route.js', import.meta.url), 'utf8'))
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  for (const [provider, cost] of [['vela', 0], ['nano-banana', 16]]) {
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
    sharp, Response, layerError, rasterChoices, normalizeSource, LEGACY_FAL_LAYER_MODEL, NANO_BANANA_LAYER_MODEL,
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
  assert.equal(initial.separationCreditCost, 16);
  assert.deepEqual(initial.sources.map(({ key }) => key), ['original']);
  assert.deepEqual(initial.jobs, []);
  const result = await handlers.POST(new Request(url + '&action=prepare&layout=original&source=original', { method: 'POST' }));
  const draft = await result.json();
  assert.equal(draft.state, 'prepared');
  assert.deepEqual([draft.width, draft.height], [100, 160]);
  assert.deepEqual((await readRaster(store.source(project.id, draft.id))).data, (await readRaster(source)).data);
  assert.equal((await open()).jobs[0].id, draft.id);
});

test('Separate Art checks credit balance, charges once after validation, and resumes billing without a second Gemini call', async t => {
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
  let submissions = 0;
  let credits = 15, billingCalls = 0, actualDebits = 0;
  const paid = new Map();
  const env = { FAL_KEY: 'legacy-only' };
  const handlers = vm.runInNewContext(route + '\n({ GET, POST })', {
    sharp, Response, layerError, rasterChoices, LEGACY_FAL_LAYER_MODEL, NANO_BANANA_LAYER_MODEL,
    getSeparateArtSettings: () => getSeparateArtSettings('nano-banana'),
    process: { env }, projectExpiresAt: () => new Date(expires),
    objectProject: request => ({ project, user: { id: 'designer' }, params: new URL(request.url).searchParams }),
    jobStore: () => store, enforceRateLimit: () => ({ success: true }),
    after: task => pending.push(task), errorResponse: error => { throw error; },
    adminSupabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { credits } }) }) }) }) },
    chargeCreditsVerified: async ({ amount, idempotencyKey, userId, projectId }) => {
      billingCalls++;
      assert.equal(amount, 16);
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
    generateNanoBananaLayers: options => generateNanoBananaLayers({ ...options,
      fetchImpl: async (url, init) => {
        submissions++;
        assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
        assert.equal(init.method, 'POST');
        assert.equal(init.headers['x-goog-api-key'], 'google-test-key');
        assert.equal(init.headers['Api-Revision'], '2026-05-20');
        const body = JSON.parse(init.body);
        assert.equal(body.model, 'gemini-nano-banana-3');
        assert.equal(body.store, false);
        assert.deepEqual(body.response_format, { type: 'image', image_size: '1K', mime_type: 'image/png' });
        assert.equal(body.generation_config.thinking_level, 'medium');
        assert.deepEqual(Buffer.from(body.input[0].data, 'base64'), source);
        assert.match(body.input[1].text, /6 full-canvas/);
        const image = buffer => ({ type: 'image', mime_type: 'image/png', data: buffer.toString('base64') });
        return Response.json({ status: 'completed', steps: [
          { type: 'thought', content: [image(source)] },
          { type: 'model_output', content: [image(images[3]), { type: 'text', text: 'Base' }] },
          { type: 'model_output', content: images.slice(0, 3).map(image) },
        ], usage: { total_input_tokens: 501, total_output_tokens: 4480, total_thought_tokens: 50,
          output_tokens_by_modality: [{ modality: 'image', tokens: 4480 }], extra: 'ignored' } });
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
  await assert.rejects(separate(), /Gemini API key/);
  env.GEMINI_API_KEY = 'google-test-key';
  assert.equal((await separate()).code, 'INSUFFICIENT_CREDITS');
  assert.equal(pending.length, 0);
  assert.equal(submissions, 0);
  credits = 16;
  await Promise.all([separate(), separate()]);
  assert.equal(pending.length, 1);
  await pending.shift()();
  assert.equal(store.get(project.id, draft.id).awaitingPayment, true);
  assert.throws(() => store.assets(project.id, draft.id), /Finish separating/);
  delete env.GEMINI_API_KEY;
  await separate();
  await pending.shift()();
  const { job, parts } = store.assets(project.id, draft.id);
  assert.equal(submissions, 1);
  assert.equal(credits, 0);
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
  assert.equal((await call('GET', {})).separationCreditCost, 16);
  const [entry] = await call('GET', { job: draft.id, view: 'generation-log' });
  assert.equal(entry.response.status, 'layers_received');
  assert.equal(entry.request.provider, 'google');
  assert.deepEqual(entry.response.usage, { total_input_tokens: 501, total_output_tokens: 4480, total_thought_tokens: 50, image_output_tokens: 4480 });
  assert.ok(!JSON.stringify(entry).includes(source.toString('base64')));
  assert.ok(!JSON.stringify(entry).includes('google-test-key'));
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
    fetchImpl: async (_, init) => {
      const [image] = JSON.parse(init.body).input;
      assert.equal(image.mime_type, 'image/webp');
      assert.deepEqual(Buffer.from(image.data, 'base64'), reference.image);
      return Response.json({ error: { message: 'sensitive provider details' } }, { status: 429 });
    },
  }), /usage limit/);
  const [entry] = store.generationLog(projectId, job.id);
  assert.equal(entry.response.httpStatus, 429);
  assert.ok(!JSON.stringify(entry).includes('sensitive provider details'));
  assert.equal(entry.request.inputs[0].bytes, reference.image.length);
  assert.equal(store.hasStagedNativeLayers(projectId, job.id), false);
  assert.deepEqual(store.source(projectId, job.id), source);
});

test('incomplete Gemini output cannot be staged or silently resubmitted', async t => {
  const store = openJobStore(':memory:');
  t.after(() => store.close());
  const projectId = 'incomplete';
  const source = await png('<rect width="100" height="160" fill="#123"/>');
  const job = store.prepare(projectId, 'Art', source, 100, 160, Date.now() + 60_000, NANO_BANANA_LAYER_MODEL);
  const token = store.claim(projectId, job.id);
  let calls = 0;
  await assert.rejects(generateNanoBananaLayers({ store, projectId, job, token, apiKey: 'test',
    fetchImpl: async () => {
      calls++;
      return Response.json({ status: 'completed', steps: [{ type: 'model_output', content: [
        { type: 'image', mime_type: 'image/png', data: source.toString('base64') },
      ] }] });
    },
  }), /incomplete set/);
  assert.equal(calls, 1);
  assert.equal(store.hasStagedNativeLayers(projectId, job.id), false);
  assert.equal(store.generationLog(projectId, job.id)[0].response.status, 'provider_error');
});

test('an already submitted fal job resumes by ID and preserves its ledger key', async t => {
  const store = openJobStore(':memory:');
  t.after(() => store.close());
  const images = await Promise.all([
    png('<rect width="100" height="160" fill="#123"/>'),
    png('<circle cx="35" cy="45" r="15" fill="#fff"/>'),
    png('<circle cx="70" cy="90" r="18" fill="#fca"/>'),
  ]);
  const project = { id: 'pending-fal' };
  const expires = Date.now() + 60_000;
  const draft = store.prepare(project.id, 'Art', images[0], 100, 160, expires, LEGACY_FAL_LAYER_MODEL);
  const token = store.claim(project.id, draft.id);
  store.beginGeneration(project.id, draft.id, token, { provider: 'fal', model: draft.model, inputs: [] });
  store.finishGeneration(draft.id, token, { status: 'provider_pending', requestId: 'existing-fal-id' });
  store.fail(project.id, draft.id, token, 'Failed to download');
  const pending = [];
  const bills = [];
  const post = vm.runInNewContext(route + '\nPOST', {
    sharp, Response, layerError, rasterChoices, LEGACY_FAL_LAYER_MODEL, NANO_BANANA_LAYER_MODEL,
    getSeparateArtSettings: () => getSeparateArtSettings('nano-banana'),
    process: { env: { FAL_KEY: 'old-key' } }, projectExpiresAt: () => new Date(expires),
    objectProject: request => ({ project, user: { id: 'designer' }, params: new URL(request.url).searchParams }),
    enforceRateLimit: () => ({ success: true }),
    jobStore: () => store, after: task => pending.push(task), errorResponse: error => { throw error; },
    chargeCreditsVerified: async bill => { bills.push(bill); return { transactionId: 'existing' }; },
    markCreditTransaction: async () => {},
    generateNanoBananaLayers: options => generateNanoBananaLayers({ ...options,
      fetchImpl: async () => assert.fail('No new submission expected'),
      fal: { queue: {
        status: async (model, { requestId }) => {
          assert.equal(model, LEGACY_FAL_LAYER_MODEL);
          assert.equal(requestId, 'existing-fal-id');
          return { status: 'COMPLETED' };
        },
        result: async () => ({ data: { layers: images.map((_, i) => ({ url: String(i) })) } }),
      } },
      fetchLayer: async layer => images[Number(layer.url)],
    }),
  });
  await post(new Request('http://localhost/api/object-layers?action=separate&job=' + draft.id, { method: 'POST' }));
  await pending.shift()();
  assert.equal(store.get(project.id, draft.id).state, 'ready');
  assert.equal(bills.length, 1);
  assert.equal(bills[0].amount, 16);
  assert.equal(bills[0].idempotencyKey, 'separate-art:' + draft.id);
  assert.equal(bills[0].metadata.model, LEGACY_FAL_LAYER_MODEL);
});
