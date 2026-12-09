import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { readPsd } from 'ag-psd';
import sharp from 'sharp';
import { openJobStore } from '../src/lib/objectLayers/store.mjs';
import { prepareLayerToolResult, selectedLayerImage, visibleLayerInkBounds } from '../src/lib/objectLayers/layerToolImage.mjs';
import { layerCopyPosition } from '../src/lib/objectLayers/layerCopyPosition.mjs';
import { BACKGROUND_DESIGN, isLayerHidden, layerError, sheetStackRows } from '../src/lib/objectLayers/review.mjs';
import { insertHiddenLayerCopy } from '../src/lib/objectLayers/reviewAutosave.mjs';
import { buildSheetPsd, layerOutputDocument } from '../src/lib/objectLayers/photoshop.mjs';
import { CREDIT_COST } from '../src/lib/pricing.js';
import { responseToLimitedBuffer } from '../src/lib/ssrf.js';

const vector = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="6"><path fill="red" d="M1 1h6v4H1z"/></svg>');
const layer = (width, height, background) => sharp({ create: { width, height, channels: 4, background } }).png().toBuffer();

test('layer actions place visible copies beside the source and support Undo, SVG export and refunds', async t => {
  const store = openJobStore(':memory:');
  t.after(() => store.close());
  const project = { id: 'fixture' }, user = { id: 'designer' };
  const source = await layer(20, 24, 'navy');
  const ink = await sharp(vector).png().toBuffer();
  const opaque = await layer(8, 6, 'yellow');
  const { id } = store.prepare(project.id, 'Artwork', source, 20, 24, Date.now() + 60_000, 'vela');
  store.finishSheet(project.id, id, store.claim(project.id, id), [
    { id: 0, name: 'Base', group: '', left: 0, top: 0, width: 20, height: 24, image: source },
    { id: 1, name: 'Crest', group: 'Logos', left: 5, top: 9, width: 8, height: 6, image: ink },
    { id: 2, name: 'Stripe', group: BACKGROUND_DESIGN, left: 0, top: 0, width: 8, height: 6, image: ink },
  ]);
  const job = store.get(project.id, id);
  store.save(project.id, id, job.revision, job.review.map(row => row.ids[0] === 1 ? { ...row, x: 3, y: -2 } : row));
  const jobs = [], charges = [], payments = [], refunds = [], requests = [];
  const handler = (await readFile(new URL('../src/app/api/object-layers/tool/layer/route.js', import.meta.url), 'utf8'))
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  const { POST, GET } = vm.runInNewContext(handler + '\n({POST, GET})', {
    Response, URL, isLayerHidden, layerError, selectedLayerImage, prepareLayerToolResult, visibleLayerInkBounds, CREDIT_COST, responseToLimitedBuffer,
    objectProject: request => ({ project, user, params: new URL(request.url).searchParams }),
    errorResponse: error => Response.json({ error: error.message }, { status: error.status || 500 }),
    jobStore: () => store, after: work => jobs.push(work), enforceRateLimit: () => ({ success: true }),
    console: { error() {}, warn() {} },
    async chargeCreditsVerified(data) {
      charges.push(data);
      return { transactionId: 'charge-' + charges.length };
    },
    markCreditTransaction: async payment => payments.push(payment),
    recordProviderUsage: async () => {},
    refundCreditVerified: async refund => { refunds.push(refund); return { refunded: true }; },
    async runLayerToolProvider(key, image, prompt) {
      requests.push({ key, image: await sharp(image).metadata(), prompt });
      if (prompt === 'fail') throw new Error('Provider failed');
      return { buffer: key === 'vectorize' ? vector : key === 'background' ? ink : opaque,
        receipt: { provider: 'test', endpoint: key } };
    },
  });
  const request = (params, options) => new Request('http://localhost/api/object-layers/tool/layer?' +
    new URLSearchParams({ job: id, ...params }), options);
  let target = 1;
  for (const [tool, cost, prompt] of [['vectorize', 2], ['background', 2], ['upscale', 12], ['edit', 4, 'Make it gold']]) {
    const operation = randomUUID();
    const before = store.get(project.id, id);
    const submit = () => POST(request({ operation, tool, target, revision: before.revision }, { method: 'POST', body: prompt }));
    assert.equal((await submit()).status, 202);
    assert.equal((await submit()).status, 202);
    assert.equal((await POST(request({ operation: randomUUID(), tool, target, revision: before.revision },
      { method: 'POST', body: prompt }))).status, 409);
    assert.equal(jobs.length, 1);
    assert.equal((await (await GET(request({ operation }))).json()).state, 'running');
    await jobs.shift()();
    const result = await (await GET(request({ operation }))).json();
    assert.equal(result.state, 'succeeded', result.error);
    assert.equal(charges.at(-1).amount, cost);
    assert.ok(requests.at(-1).image.hasAlpha);
    assert.equal(requests.at(-1).image.width, 8);
    assert.equal(requests.at(-1).image.height, 6);
    assert.equal(requests.at(-1).prompt, prompt || '');
    const row = result.job.review.find(item => item.ids[0] === target);
    const copy = result.job.review[result.job.review.indexOf(row) + 1];
    assert.equal(copy.ids[0], result.result);
    assert.deepEqual(row, before.review.find(item => item.ids[0] === target));
    assert.equal(isLayerHidden(row, result.job.review[0]?.designGroupHidden), false);
    assert.deepEqual([copy.group, copy.hidden], ['Logos', undefined]);
    const inkById = await visibleLayerInkBounds(store, project.id, before);
    const sourceInk = inkById.get(target) ?? before.objects.find(object => object.id === target).inkBounds;
    const copyInk = result.job.objects.find(object => object.id === copy.ids[0]).inkBounds;
    const copyLeft = copyInk.left + (copy.x || 0), copyTop = copyInk.top + (copy.y || 0);
    assert.equal(copyTop, sourceInk.top + (row.y || 0));
    for (const other of before.review) {
      const otherInk = inkById.get(other.ids[0]) ?? before.objects.find(object => object.id === other.ids[0]).inkBounds;
      const left = otherInk.left + (other.x || 0), top = otherInk.top + (other.y || 0);
      assert.ok(copyLeft >= left + otherInk.width || copyLeft + copyInk.width <= left ||
        copyTop >= top + otherInk.height || copyTop + copyInk.height <= top);
    }
    const rendered = store.layerImage(project.id, id, copy.ids[0]);
    const alpha = await sharp(rendered).extractChannel('alpha').raw().toBuffer();
    assert.ok(alpha[0] < 8, 'transparent corner is preserved after resampling');
    assert.ok(alpha.some(value => value > 0));
    if (tool === 'vectorize') {
      const response = await GET(request({ svg: copy.ids[0] }));
      assert.equal(response.headers.get('content-type'), 'image/svg+xml');
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), vector);
      const psd = readPsd(await buildSheetPsd(await layerOutputDocument(store.assets(project.id, id), 1)),
        { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
      const [originalLayer, vectorLayer] = psd.children.find(child => child.name === 'Logos').children;
      assert.deepEqual([originalLayer.left, originalLayer.top, originalLayer.hidden], [8, 7, false]);
      assert.deepEqual([vectorLayer.left, vectorLayer.top, vectorLayer.hidden], [5 + (copy.x || 0), 9 + (copy.y || 0), false]);
      const undone = store.save(project.id, id, result.job.revision, insertHiddenLayerCopy(before.review, copy, target));
      assert.ok(!undone.review.find(item => item.ids[0] === target).hidden);
      assert.equal(undone.review.find(item => item.ids[0] === copy.ids[0]).hidden, true);
      const redone = store.save(project.id, id, undone.revision, result.job.review);
      assert.equal(isLayerHidden(redone.review.find(item => item.ids[0] === target)), false);
      assert.equal(isLayerHidden(redone.review.find(item => item.ids[0] === copy.ids[0])), false);
    }
    target = copy.ids[0];
  }
  const beforeFailure = store.get(project.id, id);
  const operation = randomUUID();
  await POST(request({ operation, tool: 'edit', target, revision: beforeFailure.revision }, { method: 'POST', body: 'fail' }));
  await jobs.shift()();
  assert.match((await (await GET(request({ operation }))).json()).error, /Credits refunded/);
  assert.deepEqual(store.get(project.id, id).review, beforeFailure.review);
  assert.equal(refunds.length, 1);
  assert.equal(payments.length, 4);
  const baseAction = randomUUID();
  await POST(request({ operation: baseAction, tool: 'upscale', target: 0, revision: beforeFailure.revision }, { method: 'POST' }));
  await jobs.shift()();
  const afterBase = await (await GET(request({ operation: baseAction }))).json();
  assert.deepEqual(afterBase.job.review[0], beforeFailure.review[0]);
  assert.equal(sheetStackRows(afterBase.job.review)[1].ids[0], afterBase.result);
});

test('copy placement uses visible pixels and finds another space when a nearby spot is occupied', () => {
  const frame = { left: 0, top: 0, width: 800, height: 900 };
  const source = { ids: [1], x: 40, y: -20 };
  const occupied = { ids: [2], x: 164, y: -20 };
  const ink = { left: 280, top: 130, width: 92, height: 78 };
  const part = { ...frame, inkBounds: ink };
  const job = { width: 800, objects: [{ ...frame, id: 1 }, { ...frame, id: 2 }], review: [source, occupied] };
  const measured = new Map([[1, ink], [2, ink]]);
  assert.deepEqual(layerCopyPosition(job, source, part, measured), { x: -84, y: -20 });
  occupied.hidden = true;
  assert.deepEqual(layerCopyPosition(job, source, part, measured), { x: 164, y: -20 });
});
