import test from 'node:test';
import { artworkResponse } from '../src/lib/objectLayers/artworkResponse.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import sharp from 'sharp';
import { initializeCanvas, readPsd } from 'ag-psd';
import { normalizeSource, readRaster } from '../src/lib/objectLayers/raster.mjs';
import { layerError, needsFreshVelaSheet, rasterChoices, VELA_DESIGN_VERSION } from '../src/lib/objectLayers/review.mjs';
import { getSeparateArtSettings } from '../src/lib/objectLayers/settings.mjs';
import { openJobStore } from '../src/lib/objectLayers/store.mjs';
import { generateVelaLayers, prepareLayerReference } from '../src/lib/objectLayers/generateVelaLayers.mjs';
import { frameSavedObjects } from '../src/lib/objectLayers/objectFrame.mjs';
import { upgradeRecoveredDesign } from '../src/lib/objectLayers/upgradeRecoveredDesign.mjs';
import { requestVelaImage, validateLocalOpenAiInput, VELA_REFERENCE_MAX_BYTES } from '../src/lib/localOpenAiExtraction.mjs';
import { buildSheetPsd, layerOutputDocument, renderToolSource } from '../src/lib/objectLayers/photoshop.mjs';
import { responseToLimitedBuffer } from '../src/lib/ssrf.js';
import { artworkExportName, artworkImageFormat } from '../src/lib/artworkExport.mjs';
import { encodeArtworkImage } from '../src/lib/artworkExportServer.js';
import { sheetOutputScale } from '../src/lib/objectLayers/sheetOutput.mjs';
import { generateWhiteComposition } from '../src/lib/objectLayers/whiteComposition.mjs';
import { packedSheetRegions } from '../src/lib/objectLayers/sheetGutters.mjs';

initializeCanvas(() => { throw Error('Expected pixel data'); },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

const route = (await readFile(new URL('../src/app/api/object-layers/route.js', import.meta.url), 'utf8'))
  .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
const edits = 'https://api.openai.com/v1/images/edits';

test('an oversized HD reference fits the VELA upload without resizing or losing transparent artwork', async () => {
  const png = await sharp({ create: { width: 2048, height: 2048, channels: 4, background: '#785abe80' } })
    .png({ compressionLevel: 0 }).toBuffer();
  assert.ok(png.length > VELA_REFERENCE_MAX_BYTES);
  const input = await prepareLayerReference({ image: png, filename: 'artwork.png', mime: 'image/png' });
  validateLocalOpenAiInput(input.image, input.mime);
  assert.equal(input.filename, 'artwork.webp');
  const { width, height } = await sharp(input.image).metadata();
  assert.deepEqual([width, height], [2048, 2048]);
  assert.deepEqual(await sharp(input.image).raw().toBuffer(), await sharp(png).raw().toBuffer());
});

test('only saved upscales and drafts derived from their exact pixels qualify as project HD sources', t => {
  const store = openJobStore(':memory:');
  t.after(() => store.close());
  const create = (label, pixels, version, project = 'jersey') =>
    store.prepare(project, label, Buffer.from(pixels), 3, 4, Date.now() + 60000, 'vela', version).id;
  const original = create('Generated artwork', 'original', 'flat');
  const hd = create('Upscaled artwork', 'upscaled', 'hd');
  const redraw = create('Original composition', 'upscaled', 'redraw');
  const other = create('Attached artwork', 'upscaled', 'other', 'another-project');
  assert.equal(store.usesUpscaledSource('jersey', original), false);
  assert.equal(store.usesUpscaledSource('jersey', hd), true);
  assert.equal(store.usesUpscaledSource('jersey', redraw), true);
  assert.equal(store.usesUpscaledSource('another-project', other), false);
});

async function setup(t, { failFirstEdit = false, failFirstRemoval = false, unregistered = false, repeated = false, shifted = false, missingCutout = false,
  recoverCutout = false, joinedArtwork = false, legacySheet = false,
  apiKey = 'test-only', savedUpscale = false, repairMissingObject = false, failRepairRemoval = false } = {}) {
  const store = openJobStore(':memory:');
  t.after(() => store.close());
  if (legacySheet) {
    const begin = store.beginGeneration.bind(store);
    store.beginGeneration = (project, job, token, request) =>
      begin(project, job, token, { ...request, sheetFormat: 'white-object-sheet-birefnet-v1' });
  }
  const panel = repairMissingObject
    ? '<path fill="#102053" d="M0 24H72L0 84Z"/><path fill="#ed9730" d="M0 24H55L0 42Z"/>'
    : '<rect x="0" y="24" width="36" height="60" fill="#102053"/>' +
      (joinedArtwork ? '<path fill="#ed9730" d="M20 74l26-12 17 10-28 25-15-8z"/>' : '');
  const emblem = '<circle cx="125" cy="112" r="24" fill="#123456"/><circle cx="125" cy="112" r="14" fill="white"/>';
  const svg = (width, height, art, white = true) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${white ? '<rect width="100%" height="100%" fill="white"/>' : ''}${art}</svg>`)).png().toBuffer();
  const original = await svg(200, 250, panel + emblem);
  const input = savedUpscale ? await sharp(original).resize({ height: 1250 }).png().toBuffer() : original;
  const calls = [], pending = [], removalCalls = [];
  let whiteSheet, transparentSheet;
  async function transport(url, init) {
    calls.push(url);
    assert.equal(init.body.get('model'), 'gpt-image-2.6-sunburst');
    assert.equal(url, edits);
    assert.equal(init.body.get('n'), '1');
    const prompt = init.body.get('prompt');
    assert.deepEqual(Buffer.from(await init.body.get('image[]').arrayBuffer()), await normalizeSource(input));
    if (prompt.startsWith('Generate ONE square asset sheet')) {
      assert.equal(init.body.getAll('image[]').length, 1);
      assert.match(prompt, /pure white for the entire temporary background/);
      const ring = '<path d="M45 45h220v220H45z M90 90v100h100V90z" fill-rule="evenodd" fill="white"/>';
      [whiteSheet, transparentSheet] = await Promise.all([
        svg(2048, 2048, ring), svg(2048, 2048, ring, false),
      ]);
      return Response.json({ data: [{ b64_json: whiteSheet.toString('base64') }] });
    }
    assert.equal(init.body.getAll('image[]').length, 1);
    assert.equal(init.body.get('quality'), 'high');
    if (failFirstEdit) {
      failFirstEdit = false;
      return new Response(null, { status: 503 });
    }
    assert.equal(init.body.get('background'), 'opaque');
    let art = unregistered
      ? `<g transform="translate(260 142) scale(2.385 2.388)">${panel.replace('#102053','#ec2110')}</g><g transform="translate(785 42) scale(2.385 2.388)">${emblem}</g>`
      : `<g transform="translate(102 42) scale(2.385 2.388)">${panel}</g><g transform="translate(${shifted ? 881 : 785} 42) scale(2.385 2.388)">${emblem}</g>`;
    unregistered = false;
    if (repairMissingObject) {
      art = prompt.startsWith('Isolate ONE complete object')
        ? `<g transform="translate(340 120) scale(4)">${emblem}</g>`
        : `<g transform="translate(102 42) scale(2.385 2.388)">${panel}</g>`;
    }
    if (repeated) art = [102, 785].map(x => `<g transform="translate(${x} 42) scale(2.385 2.388)">${panel}${emblem}</g>`).join('');
    [whiteSheet, transparentSheet] = await Promise.all([svg(2048, 2048, art), svg(2048, 2048, missingCutout ? art.replace(emblem, '') : art, false)]);
    return Response.json({ data: [{ b64_json: whiteSheet.toString('base64') }] }, { headers: { 'x-request-id': 'test-provider-id' } });
  }
  const project = { id: 'jersey', name: 'Jersey', ...(savedUpscale && { generated_image_url: 'flat', upscaled_image_url: 'hd' }) };
  const handlers = vm.runInNewContext(route + '\n({ GET, POST })', {
    artworkResponse,
    process: { env: { OBJECT_LAYERS_PROVIDER: 'vela' } },
    getSeparateArtSettings: () => getSeparateArtSettings('vela'),
    NANO_BANANA_LAYER_MODEL: 'gemini-nano-banana-3', LEGACY_FAL_LAYER_MODEL: 'google/nano-banana-3/layer-decomposition',
    sharp, Response, layerError, needsFreshVelaSheet, rasterChoices, normalizeSource, responseToLimitedBuffer, upgradeRecoveredDesign,
    artworkExportName, artworkImageFormat, encodeArtworkImage, layerOutputDocument, renderToolSource, sheetOutputScale,
    isOwnedStorageUrl: url => url === 'hd',
    fetchStoredAsset: async url => { assert.equal(url, 'hd'); return { buffer: input, response: { ok: true } }; },
    DEFAULT_MAX_UPSCALED_IMAGE_BYTES: 96 * 1024 * 1024,
    VELA_DESIGN_VERSION,
    objectProject: request => ({ project, user: { id: 'designer' }, params: new URL(request.url).searchParams }),
    jobStore: () => store,
    enforceRateLimit: () => ({ success: true }),
    projectExpiresAt: () => new Date(Date.now() + 300_000),
    localOpenAiModel: () => 'gpt-image-2.6-sunburst',
    isLocalOpenAiRequest: () => true,
    readLocalOpenAiKey: () => apiKey,
    errorResponse: error => { throw error; },
    after: work => pending.push(work),
    frameSavedObjects,
    generateVelaLayers: options => generateVelaLayers({ ...options,
      removeBackground: async sheet => {
        removalCalls.push(sheet);
        if (failRepairRemoval && calls.length === 2) {
          failRepairRemoval = false;
          throw new Error('Simulated replacement mask outage');
        }
        if (!whiteSheet || failFirstRemoval) {
          failFirstRemoval = false;
          throw new Error('Simulated remover outage');
        }
        if (!sheet.equals(whiteSheet)) {
          if (!recoverCutout) throw Error('Simulated retry dropped the same object');
          const fullResult = await svg(2048, 2048, '<g transform="translate(785 42) scale(2.385 2.388)">' + emblem + '</g>', false);
          const opaque = await sharp(whiteSheet).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
          const cell = packedSheetRegions({ info: opaque.info }, opaque.data, 12, { compact: true }).at(-1);
          const scale = 1792 / Math.max(cell.width, cell.height);
          const width = Math.round(cell.width * scale), height = Math.round(cell.height * scale);
          const left = Math.floor((2048 - width) / 2), top = Math.floor((2048 - height) / 2);
          return sharp(fullResult).extract(cell)
            .resize(width, height, { fit: 'fill' }).extend({ left, top, right: 2048 - width - left, bottom: 2048 - height - top, background: '#00000000' })
            .png().toBuffer();
        }
        return transparentSheet;
      },
      send: args => requestVelaImage({ ...args, fetchImpl: transport }),
    }),
  });
  function request(method, query, body) {
    return handlers[method](new Request('http://localhost/api/object-layers?' + new URLSearchParams(query), { method, body }));
  }
  const opening = await (await request('GET', {})).json();
  assert.equal(opening.separationVelaPro, false);
  assert.equal(opening.separationCreditCost, 0);
  assert.equal(opening.jobs.length, 0);
  const prepared = await (await request('POST', { action: 'prepare', source: savedUpscale ? 'upscaled' : 'attached' }, savedUpscale ? undefined : input)).json();
  assert.equal(prepared.state, 'prepared');
  const thumbnail = await request('GET', { job: prepared.id, view: 'thumbnail' });
  assert.equal(thumbnail.headers.get('content-type'), 'image/png');
  if (savedUpscale) {
    assert.equal(prepared.label, 'Upscaled artwork');
    const source = await request('GET', { job: prepared.id, view: 'source' });
    assert.deepEqual(Buffer.from(await source.arrayBuffer()), await normalizeSource(input));
    assert.equal((await sharp(Buffer.from(await thumbnail.arrayBuffer())).metadata()).height, 1024);
    assert.equal(prepared.height, 1250);
  }
  assert.deepEqual(calls, []);
  assert.equal(pending.length, 0);
  return {
    calls, pending, removalCalls,
    generate: async (layout = '', fresh = false) => (await request('POST', { action: 'separate', job: prepared.id, layout, fresh: fresh ? '1' : '0' })).json(),
    repair: async () => (await request('POST', { action: 'separate', job: prepared.id, layout: 'original', repair: '1' })).json(),
    status: async () => (await request('GET', { job: prepared.id })).json(),
    exportImage: (format, revision) => request('POST', { action: 'export-image', job: prepared.id, format, ...(revision != null && { revision }) }),
    save: (revision, rows) => store.save(project.id, prepared.id, revision, rows),
    assets: () => store.assets(project.id, prepared.id),
    log: async () => (await request('GET', { job: prepared.id, view: 'generation-log' })).json(),
    sheet: async attempt => (await request('GET', { job: prepared.id, view: 'generated-sheet', attempt })).arrayBuffer(),
    upgradeDesign: async () => (await request('POST', { action: 'upgrade-design', job: prepared.id })).json(),
    async saveEarlierLayers({ differentDesign = false, sourceRegistered = false } = {}) {
      const art = differentDesign ? panel.replace('#102053', '#ed2a16') : panel;
      const smaller = '<g transform="scale(.5)">' + art + emblem + '</g>';
      const source = await svg(100, 125, smaller);
      const expires = Date.now() + 300_000;
      const earlier = store.prepare(project.id, 'Earlier composition', source, 100, 125, expires, prepared.model, 'earlier');
      const token = store.claim(project.id, earlier.id);
      await store.finishObjectFrame(project.id, earlier.id, token, [
        { id: 0, name: 'Canvas', group: '', left: 0, top: 0, width: 100, height: 125, originalLayout: true,
          ...(sourceRegistered && { sourceRegistered, remainingOnBase: true }), image: await svg(100, 125, '') },
        { id: 1, name: 'Layer 1', group: 'Background Design', left: 0, top: 12, width: 18, height: 30,
          image: await svg(18, 30, `<g transform="translate(0 -12) scale(.5)">${art}</g>`, false) },
        { id: 2, name: 'Emblem', group: 'Artwork objects', left: 50, top: 44, width: 25, height: 24,
          image: await svg(25, 24, `<g transform="translate(-50 -44) scale(.5)">${emblem}</g>`, false) },
      ]);
      const ready = store.get(project.id, earlier.id);
      store.save(project.id, earlier.id, ready.revision, ready.review.map(row => row.ids[0] === 1
        ? { ...row, name: 'Border panel', hidden: true } : row));
    },
    recordPriorFramingError(message = 'VELA changed the background framing. Retry this artwork.') {
      const token = store.claim(project.id, prepared.id);
      store.fail(project.id, prepared.id, token, message);
    },
  };
}

test('a single missing object is repaired, and a mask outage reuses the replacement sheet', async t => {
  const app = await setup(t, { repairMissingObject: true, failRepairRemoval: true });
  await app.generate();
  await app.pending.shift()();
  const failed = await app.status();
  assert.equal(failed.state, 'failed');
  assert.ok(failed.repairAttempt);
  await Promise.all([app.repair(), app.repair()]);
  assert.equal(app.pending.length, 1);
  await app.pending.shift()();
  const interrupted = await app.status();
  assert.equal(interrupted.state, 'failed');
  assert.equal(interrupted.repairAttempt, failed.repairAttempt);
  assert.match(interrupted.message, /^Background Remover/);
  await app.repair();
  await app.pending.shift()();
  const ready = await app.status();
  assert.equal(ready.state, 'ready', ready.message);
  assert.equal(ready.repairAttempt, null);
  assert.equal(ready.objects.length, 3);
  assert.equal(app.calls.length, 2);
  assert.equal(app.removalCalls.length, 3);
  assert.deepEqual(app.removalCalls[1], app.removalCalls[2]);
  assert.equal((await app.log())[0].request.layout, 'repair');
  const [, kept, repaired] = ready.objects;
  assert.ok(kept.left <= 4 && Math.abs(kept.top - 24) <= 4, JSON.stringify(kept));
  assert.ok(Math.abs(repaired.left - 101) <= 4 && Math.abs(repaired.top - 88) <= 4, JSON.stringify(repaired));
  const { source, parts } = app.assets();
  const file = await buildSheetPsd({ raster: await readRaster(source), parts, objects: ready.objects, review: ready.review });
  const psd = readPsd(file, { useImageData: true });
  const leaves = layers => layers.flatMap(layer => layer.children ? leaves(layer.children) : [layer.name]);
  assert.deepEqual(leaves(psd.children).sort(), ['Base color', 'Layer 1', 'Layer 2', 'Original artwork (reference)']);
});

test('a joined motif moves as one layer while a separate emblem stays editable', async t => {
  const app = await setup(t, { joinedArtwork: true });
  await app.generate();
  await app.pending.shift()();
  const { job, parts } = app.assets();
  assert.equal(job.state, 'ready');
  assert.equal(parts.length, 3);
  assert.equal(app.removalCalls.length, 1);
  const [entry] = await app.log();
  assert.match(entry.request.prompt, /share a contour and cannot be lifted cleanly, keep them together/);
  assert.match(entry.request.prompt, /Lift each independent border, edge ornament, logo, text block, number or illustration as a whole/);
  const [joined, emblem] = parts.slice(1);
  const colorAt = async (part, x, y) => [...await sharp(part.image)
    .extract({ left: x - part.left, top: y - part.top, width: 1, height: 1 }).ensureAlpha().raw().toBuffer()];
  assert.deepEqual(await colorAt(joined, 10, 40), [16, 32, 83, 255]);
  assert.deepEqual(await colorAt(joined, 41, 78), [237, 151, 48, 255]);
  app.save(job.revision, job.review.map(row => row.ids.includes(joined.id) ? { ...row, x: 5, y: 7 } : row));
  const { job: moved } = app.assets();
  assert.deepEqual(moved.review.find(row => row.ids.includes(joined.id)),
    { ...job.review.find(row => row.ids.includes(joined.id)), x: 5, y: 7 });
  assert.deepEqual(moved.review.find(row => row.ids.includes(emblem.id)), job.review.find(row => row.ids.includes(emblem.id)));
});

test('raster downloads use the open source before generation and the visible, edited artboard afterwards', async t => {
  const app = await setup(t);
  const source = await app.exportImage('png');
  assert.equal(source.headers.get('content-disposition'), 'attachment; filename="Jersey.png"');
  const original = await sharp(Buffer.from(await source.arrayBuffer())).metadata();
  assert.deepEqual([original.width, original.height], [200, 250]);
  assert.deepEqual(app.calls, []);
  await app.generate();
  await app.pending.shift()();
  const job = await app.status();
  const edited = app.save(job.revision, job.review.map(row => row.ids[0] === 0 ? { ...row, hidden: true } : { ...row, x: 50 }));
  await assert.rejects(app.exportImage('png', job.revision), /artwork changed/i);
  const png = await app.exportImage('png', edited.revision);
  assert.equal(png.headers.get('content-type'), 'image/png');
  const { data, info } = await sharp(Buffer.from(await png.arrayBuffer())).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [400, 500]);
  const alpha = (x, y) => data[(y * info.width + x) * 4 + 3];
  const firstLayer = job.objects[1];
  const x = firstLayer.left * 2 + firstLayer.width;
  const y = firstLayer.top * 2 + firstLayer.height;
  assert.equal(alpha(x, y), 0);
  assert.equal(alpha(x + 100, y), 255);
  const hidden = app.save(edited.revision, edited.review.map(row => ({ ...row, hidden: true })));
  const jpeg = await app.exportImage('jpg', hidden.revision);
  assert.equal(jpeg.headers.get('content-type'), 'image/jpeg');
  const white = await sharp(Buffer.from(await jpeg.arrayBuffer())).raw().toBuffer();
  assert.ok(white.every(value => value === 255));
});

test('the canvas and VELA use the same saved HD pixels beyond thumbnail resolution', async t => {
  const app = await setup(t, { savedUpscale: true });
  await app.generate();
  await app.pending.shift()();
  assert.deepEqual(app.calls, [edits]);
  assert.equal((await app.status()).state, 'ready');
});

test('object layout generates once and keeps white ink, transparent holes and clean bounds', async t => {
  const app = await setup(t);
  await Promise.all([app.generate('objects'), app.generate('objects')]);
  assert.equal(app.pending.length, 1);
  await app.pending.shift()();
  assert.deepEqual(app.calls, [edits]);
  const { job, parts } = app.assets();
  assert.equal(job.width, 2048);
  assert.equal(job.height, 2048);
  assert.equal(parts[0].objectFrame, true);
  assert.equal(parts.length, 2);
  assert.equal(parts[1].name, 'Object 1');
  const { image, width, height } = parts[1];
  assert.equal(width, height);
  const pixels = await sharp(image).ensureAlpha().raw().toBuffer();
  assert.deepEqual([...pixels.subarray(0, 4)], [255, 255, 255, 255]);
  assert.equal(pixels[(Math.floor(height / 2) * width + Math.floor(width / 2)) * 4 + 3], 0);
});

test('Generate claims once and retries a failed image edit directly', async t => {
  const app = await setup(t, { failFirstEdit: true });
  const submitted = await Promise.all([app.generate(), app.generate()]);
  assert.ok(submitted.every(job => job.state === 'running'));
  assert.equal(app.pending.length, 1);
  assert.deepEqual(app.calls, []);
  await app.pending.shift()();
  assert.equal((await app.status()).state, 'failed');
  assert.deepEqual(app.calls, [edits]);

  assert.equal((await app.generate()).state, 'running');
  await app.pending.shift()();
  const job = await app.status();
  assert.equal(job.state, 'ready');
  assert.deepEqual(job.review.map(layer => [layer.name, layer.group]), [['Canvas', ''], ['Layer 1', 'Artwork objects'], ['Layer 2', 'Artwork objects']]);
  assert.equal((await app.generate()).state, 'ready');
  assert.equal(app.pending.length, 0);
  assert.deepEqual(app.calls, [edits, edits]);
  assert.equal(app.removalCalls.length, 1);

  const { source, parts } = app.assets();
  const raster = await readRaster(source);
  const file = await buildSheetPsd({ raster, parts, objects: job.objects, review: job.review });
  const psd = readPsd(file, { useImageData: true });
  const artworkFolder = psd.children.find(layer => layer.name === 'Artwork objects');
  assert.deepEqual(artworkFolder?.children.map(layer => layer.name), ['Layer 1', 'Layer 2']);
  const generated = Buffer.from(psd.imageData.data);
  assert.equal(generated.length, raster.data.length);
  const whiteInk = parts[2];
  const art = await sharp(whiteInk.image).ensureAlpha().raw().toBuffer();
  const center = (Math.floor(whiteInk.height / 2) * whiteInk.width + Math.floor(whiteInk.width / 2)) * 4;
  assert.deepEqual([...art.subarray(center, center + 4)], [255, 255, 255, 255]);
  assert.equal(art[3], 0);
  const receipts = await app.log();
  assert.equal(receipts.length, 2);
  assert.equal(receipts[0].response.requestId, 'test-provider-id');
  assert.equal(receipts[1].response.httpStatus, 503);
  assert.equal(receipts[1].hasSheet, false);
});

test('a remover outage retries the saved VELA sheet without another image edit', async t => {
  const app = await setup(t, { failFirstRemoval: true });
  await app.generate();
  await app.pending.shift()();
  const failed = await app.status();
  assert.match(failed.message, /Background Remover could not process the saved VELA sheet/);
  assert.ok(failed.savedCompositionAttempt);
  await app.generate();
  await app.pending.shift()();
  assert.equal((await app.status()).state, 'ready');
  assert.deepEqual(app.calls, [edits]);
  assert.equal(app.removalCalls.length, 2);
});

test('a repeated full composition is stopped before paying for background removal', async t => {
  const app = await setup(t, { repeated: true });
  await app.generate();
  await app.pending.shift()();
  const failed = await app.status();
  assert.match(failed.message, /VELA repeated the full artwork/);
  assert.ok(failed.savedCompositionAttempt);
  assert.equal(app.removalCalls.length, 0);
});

test('a missing BiRefNet cutout cannot be published as a finished composition', async t => {
  const app = await setup(t, { missingCutout: true });
  await app.generate();
  await app.pending.shift()();
  const failed = await app.status();
  assert.equal(failed.state, 'failed');
  assert.match(failed.message, /Background Remover dropped part of an object/);
  assert.equal(app.removalCalls.length, 2);
});

test('a legacy retry can restore verified saved layers for the same artwork without another provider call', async t => {
  const app = await setup(t, { missingCutout: true, legacySheet: true });
  await app.generate();
  await app.pending.shift()();
  const failed = await app.status();
  assert.match(failed.message, /Background Remover dropped part of an object/);
  await app.saveEarlierLayers();

  await app.generate();
  await app.pending.shift()();
  const restored = await app.status();
  assert.equal(restored.state, 'ready');
  assert.equal(restored.method, 'Restored saved composition');
  assert.equal(restored.savedCompositionAttempt, failed.savedCompositionAttempt);
  assert.deepEqual(restored.review.map(({ name, group }) => [name, group]),
    [['Canvas', ''], ['Border panel', 'Background Design'], ['Emblem', 'Artwork objects']]);
  assert.ok(restored.review.every(row => !row.hidden));
  assert.deepEqual(restored.objects.slice(1).map(({ left, top, width, height }) => [left, top, width, height]),
    [[0, 24, 36, 60], [100, 88, 50, 48]]);
  assert.deepEqual(app.calls, [edits]);
  assert.equal(app.removalCalls.length, 2);
});

test('a previous separation with different artwork cannot replace a failed sheet', async t => {
  const app = await setup(t, { missingCutout: true });
  await app.saveEarlierLayers({ differentDesign: true });
  await app.generate();
  await app.pending.shift()();
  const job = await app.status();
  assert.equal(job.state, 'failed');
  assert.match(job.message, /Background Remover dropped part of an object/);
  assert.equal(app.removalCalls.length, 2);
});

test('failed VELA generation does not restore original-pixel layers from an older separation', async t => {
  const app = await setup(t, { missingCutout: true });
  await app.saveEarlierLayers({ sourceRegistered: true });
  await app.generate();
  await app.pending.shift()();
  const job = await app.status();
  assert.equal(job.state, 'failed');
  assert.ok(job.savedCompositionAttempt);
  assert.equal(job.objects.length, 0);
});

test('an omitted object is recovered with one targeted BiRefNet pass using the same generated sheet', async t => {
  const app = await setup(t, { missingCutout: true, recoverCutout: true });
  await app.generate();
  await app.pending.shift()();
  const job = await app.status();
  assert.equal(job.state, 'ready', job.message);
  assert.equal(job.objects.length, 3);
  assert.deepEqual(app.calls, [edits]);
  assert.equal(app.removalCalls.length, 2);
});

test('an isolated cutout shifted within the sheet registers against the source without changing its ink', async t => {
  const app = await setup(t, { shifted: true });
  await app.generate();
  await app.pending.shift()();
  const job = await app.status();
  assert.equal(job.state, 'ready', job.message);
  assert.ok(Math.abs(job.objects[2].left - 101) <= 2);
  assert.ok(Math.abs(job.objects[2].top - 88) <= 2);
  assert.equal(app.removalCalls.length, 1);
});

test('a tall source keeps its proportions when arranged from a wide VELA sheet', async () => {
  const rect = '<rect x="12" y="40" width="42" height="64" fill="#102053"/>';
  const svg = (width, height, art, white = false) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${white ? '<rect width="100%" height="100%" fill="white"/>' : ''}${art}</svg>`)).png().toBuffer();
  const source = await svg(200, 400, rect, true);
  const art = `<g transform="translate(30 62) scale(2.1)">${rect}</g>`;
  const sheet = await svg(2496, 1664, art, true);
  const parts = await generateWhiteComposition(source, {
    model: 'gpt-image-2.6-sunburst',
    edit: async ({ settings, inputs }) => {
      assert.equal(settings.size, '2496x1664');
      assert.deepEqual(inputs[0].image, source);
      return { buffer: sheet };
    },
    removeBackground: async input => {
      assert.deepEqual(input, sheet);
      return svg(2496, 1664, art);
    },
  });
  assert.equal(parts.length, 2);
  assert.ok(Math.abs(parts[1].left - 12) <= 1);
  assert.ok(Math.abs(parts[1].top - 40) <= 1);
  assert.ok(Math.abs(parts[1].height - 64) <= 1);
});

test('a failed alignment without a provider key stays failed', async t => {
  const app = await setup(t, { apiKey: '' });
  app.recordPriorFramingError();
  await assert.rejects(app.generate(), /server-side VELA key/);
  assert.equal((await app.status()).state, 'failed');
  assert.equal(app.pending.length, 0);
  assert.deepEqual(app.calls, []);
});

for (const message of [
  'Could not locate editable objects in the original artwork. Retry the separation.',
  'VELA could not align editable layers with the original artwork.',
]) test('a manual retry requires a fresh provider sheet after: ' + message, async t => {
  const app = await setup(t);
  app.recordPriorFramingError(message);
  await Promise.all([app.generate('original'), app.generate('original')]);
  assert.equal(app.pending.length, 1);
  await app.pending.shift()();
  const job = await app.status();
  assert.equal(job.state, 'ready');
  assert.equal(job.objects[0].originalLayout, true);
  const [panel, emblem] = job.objects.slice(1);
  assert.equal(panel.left, 0, 'edge artwork stays at the original canvas edge');
  assert.ok(Math.abs(panel.top - 24) <= 1);
  assert.ok(Math.abs(panel.width - 36) <= 1);
  assert.ok(Math.abs(emblem.left - 101) <= 1);
  assert.ok(Math.abs(emblem.top - 88) <= 1);
  assert.deepEqual(app.calls, [edits]);
});

test('retry after the sheet changes the original artwork generates one new sheet', async t => {
  const app = await setup(t, { unregistered: true });
  await app.generate();
  await app.pending.shift()();
  const failed = await app.status();
  assert.equal(failed.state, 'failed');
  assert.equal(failed.savedCompositionAttempt, (await app.log())[0].attempt);
  await Promise.all([app.generate(), app.generate()]);
  assert.equal(app.pending.length, 1);
  await app.pending.shift()();
  assert.deepEqual(app.calls, [edits, edits]);
  const [retry, prior] = await app.log();
  assert.equal(prior.attempt, failed.savedCompositionAttempt);
  assert.equal(prior.hasSheet, true);
  assert.equal(retry.request.sheetFormat, 'white-object-sheet-birefnet-packed-v2');
  assert.match(retry.request.prompt, /Give a large diagonal or full-height piece its own space/);
  assert.match(retry.request.prompt, /background plate at the original artboard aspect ratio/);
  assert.match(retry.request.prompt, /For a solid colored base, use one small solid sample/);
  assert.equal((await app.status()).state, 'ready');
});

test('an unusable sheet is retained with its exact prompt and cannot finish using original pixels', async t => {
  const app = await setup(t, { unregistered: true });
  await app.generate();
  await app.pending.shift()();
  const job = await app.status();
  assert.equal(job.state, 'failed');
  assert.match(job.message, /changed the artwork layout or left out parts/);
  assert.equal(job.objects.length, 0);
  const [entry] = await app.log();
  assert.ok(entry.hasSheet);
  assert.equal(entry.response.requestId, 'test-provider-id');
  assert.equal(entry.request.sheetFormat, 'white-object-sheet-birefnet-packed-v2');
  assert.match(entry.request.prompt, /landscape sheet on pure white/);
  assert.match(entry.request.prompt, /continuous white gutters/);
  assert.match(entry.request.prompt, /Keep a diagonal patterned panel diagonal with its actual width, slope, ends/);
  assert.match(entry.request.prompt, /Add no colors, marks, boxes, labels, numbering, shadows or dividers/);
  assert.doesNotMatch(entry.request.prompt, /#[\da-f]{6}|background design|layer \d|design groups|four to seven/i);
  assert.equal(entry.request.model, 'gpt-image-2.6-sunburst');
  assert.equal(entry.request.inputs.length, 1);
  assert.equal((await sharp(Buffer.from(await app.sheet(entry.attempt))).metadata()).width, 2048);
  assert.deepEqual(app.calls, [edits]);
});
