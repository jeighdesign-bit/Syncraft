import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { initializeCanvas, readPsd } from 'ag-psd';
import { decodeCandidates, detectObjects } from '../src/lib/objectLayers/segmentation.mjs';
import { decompositionMasks } from '../src/lib/objectLayers/decomposition.mjs';
import { isolatedGraphics } from '../src/lib/objectLayers/isolatedGraphics.mjs';
import { normalizeSource, readRaster, separateRaster, readOwners, encodeOwners, previewImages } from '../src/lib/objectLayers/raster.mjs';
import { buildObjectPsd } from '../src/lib/objectLayers/photoshop.mjs';
import { openJobStore } from '../src/lib/objectLayers/store.mjs';
import { runSeparation } from '../src/lib/objectLayers/service.mjs';
import { initialReview, mergeDown, validateReview, rasterChoices } from '../src/lib/objectLayers/review.mjs';

initializeCanvas(() => { throw new Error('Pixel-data reader expected'); }, (width, height) => ({
  width, height, data: new Uint8ClampedArray(width * height * 4),
}));
const expiry = () => Date.now() + 3_600_000;
const sourceImage = async () => sharp(Buffer.from(`<svg width="180" height="110">
  <rect width="180" height="110" fill="#223355"/><circle cx="43" cy="49" r="22" fill="#ffab00"/>
  <circle cx="43" cy="49" r="8" fill="#223355"/><path fill="#35dbac" d="M112 23h38v17h-11v32h-27z"/></svg>`)).png().toBuffer();

function paintLayers(children, width, height) {
  const image = Buffer.alloc(width * height * 4);
  function paint(layer) {
    if (layer.hidden) return;
    if (layer.children) { layer.children.forEach(paint); return; }
    const d = layer.imageData;
    for (let y = 0; y < d.height; y++) for (let x = 0; x < d.width; x++) {
      const pos = (y * d.width + x) * 4;
      if (d.data[pos + 3]) image.set(d.data.subarray(pos, pos + 4), ((layer.top + y) * width + layer.left + x) * 4);
    }
  }
  children.forEach(paint);
  return image;
}

test('decoded Photoshop layers preserve all source pixels and holes without a visible reference', async () => {
  const source = await normalizeSource(await sourceImage());
  const store = openJobStore(':memory:');
  try {
    const job = store.prepare('abc', 'Generated', source, 180, 110, expiry());
    const token = store.claim('abc', job.id);
    assert.equal(store.claim('abc', job.id), null);
    await runSeparation(store, 'abc', job.id, token, async () => { throw Error('offline'); });
    const { job: ready, owners, backdrop } = store.assets('abc', job.id);
    assert.match(ready.method, /Local isolation/);
    assert.equal(ready.objects.length, 3);
    const map = await readOwners(owners), raster = await readRaster(source);
    assert.equal(map[49 * 180 + 43], 0);
    assert.notEqual(map[49 * 180 + 60], 0);
    const ringId = map[49 * 180 + 60];
    const rows = ready.review.map(row => row.ids.includes(ringId) ? { ...row, name: 'Ring', fill: true } : row);
    const updated = store.save('abc', job.id, 1, rows);
    assert.equal(updated.revision, 2);
    const buffer = await buildObjectPsd({ raster, owners: map, objects: ready.objects, review: rows, backdrop });
    const psd = readPsd(buffer, { useImageData: true, skipThumbnail: true });
    assert.deepEqual([psd.width, psd.height], [180, 110]);
    assert.equal(psd.children[0].hidden, true);
    assert.deepEqual(paintLayers(psd.children, 180, 110), raster.data);
    const ring = psd.children.flatMap(layer => layer.children || []).find(layer => layer.name === 'Ring');
    assert.ok(ring.left > 0 && ring.top > 0);
    ring.hidden = true;
    const withoutRing = paintLayers(psd.children, 180, 110);
    const sample = (49 * 180 + 60) * 4;
    assert.notDeepEqual(withoutRing.subarray(sample, sample + 3), raster.data.subarray(sample, sample + 3));
    psd.children.find(layer => layer.name === 'Estimated background fills').hidden = true;
    assert.equal(paintLayers(psd.children, 180, 110)[sample + 3], 0);
    store.cacheExport('abc', job.id, 2, buffer);
    assert.deepEqual(store.cachedExport('abc', job.id, 2), buffer);
    assert.throws(() => store.save('abc', job.id, 1, rows), /changed/);
    const merged = store.save('abc', job.id, 2, mergeDown(rows, 2));
    assert.equal(merged.review.length, 2);
    assert.equal(store.cachedExport('abc', job.id, 3), null);
    assert.throws(() => store.get('other', job.id), /unavailable/);
    assert.equal(store.prepare('abc', 'Reattached', source, 180, 110, expiry()).id, job.id);
  } finally { store.close(); }
});

test('overlap, native transparency and a disconnected pattern stay on the intended Photoshop layers', async () => {
  const width = 32, height = 20, data = Buffer.alloc(width * height * 4);
  for (let p = 0; p < width * height; p++) { data[p * 4] = p % 256; data[p * 4 + 3] = p % 4 === 0 ? 92 : 255; }
  const mask = async fn => {
    const raw = Buffer.alloc(width * height);
    for (let p = 0; p < raw.length; p++) raw[p] = fn(p % width, Math.floor(p / width)) ? 255 : 0;
    return sharp(raw, { raw: { width, height, channels: 1 } }).png().toBuffer();
  };
  const full = { top: 0, left: 0, bottom: 1, right: 1, group: 'Graphics' };
  const candidates = [
    { ...full, name: 'Stripes', mask: await mask(x => x < 6 || x > 11 && x < 20) },
    { ...full, name: 'Badge', mask: await mask((x,y) => x >= 3 && x < 9 && y < 5) },
  ];
  const raster = { width, height, data };
  const { owners, objects } = await separateRaster(raster, candidates);
  assert.equal(owners[3], 2); assert.equal(owners[12], 1); assert.equal(owners[width * 6 + 2], 1);
  const file = await buildObjectPsd({ raster, owners, objects, review: initialReview(objects) });
  const psd = readPsd(file, { useImageData: true, skipThumbnail: true });
  assert.deepEqual(paintLayers(psd.children, width, height), data);
  assert.deepEqual(await readOwners(await encodeOwners(owners, width, height)), owners);
  const source = await sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
  const preview = await previewImages(source, owners, width, height, null);
  assert.match(preview.index, /^data:image\/png/);
  assert.deepEqual(await readOwners(Buffer.from(preview.index.split(',')[1], 'base64')), owners);
});

test('oversized saved upscales fit the working pixel budget without stretching the artwork', async () => {
  const hd = await sharp({ create: { width: 3072, height: 5504, channels: 3, background: '#184567' } }).png().toBuffer();
  await assert.rejects(normalizeSource(hd));
  const { width, height } = await sharp(await normalizeSource(hd, { savedUpscale: true })).metadata();
  assert.ok(width * height <= 4096 ** 2);
  assert.ok(width > 3000 && height > 5400);
  assert.ok(Math.abs(width - height * 3072 / 5504) <= 1);
});

test('source selection, provider parsing and review validation reject invalid inputs', async () => {
  assert.deepEqual(rasterChoices({ generated_image_url: 'REFUNDED', svg_url: 'svg' }), []);
  assert.equal(rasterChoices({ upscaled_image_url: 'up' })[0].key, 'upscaled');
  const mask = (await sourceImage()).toString('base64');
  const parsed = decodeCandidates(JSON.stringify([{ label: 'Wheel', group: 'Graphics', box_2d: [100, 0, 500, 900], mask }]));
  assert.equal(parsed[0].bottom, 0.5);
  assert.deepEqual(decodeCandidates('[{}]'), []);
  assert.throws(() => decodeCandidates('truncated'), /incomplete/);
  const flat = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#667' } }).png().toBuffer();
  assert.deepEqual(await isolatedGraphics(flat), []);
  await assert.rejects(separateRaster(await readRaster(flat), []), /No useful/);
  const objects = [{ id: 0, name: 'Base', group: '' }, { id: 2, name: 'Logo', group: 'Logos' }];
  assert.throws(() => validateReview(initialReview(objects).reverse(), objects), /order/);
  assert.throws(() => validateReview([{ ids: [0, 2], name: 'All', group: '', fill: false }], objects), /base artwork/);
});

test('provider adapters preserve holes and ignore opaque reconstructed backgrounds', async t => {
  const previous = { gemini: process.env.GEMINI_API_KEY, fal: process.env.FAL_KEY };
  process.env.GEMINI_API_KEY = 'test'; process.env.FAL_KEY = 'test';
  t.after(() => {
    for (const [key, value] of [['GEMINI_API_KEY', previous.gemini], ['FAL_KEY', previous.fal]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const source = await sourceImage();
  const item = { label: 'Badge ring', group: 'Logos', contours: [
    [[0,0],[800,0],[800,800],[0,800]], [[200,200],[600,200],[600,600],[200,600]],
  ] };
  const semantic = await detectObjects(source, async (_url, init) => {
    assert.match(init.body, /box_2d/);
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify([item]) }] } }] });
  }, 'gemini-3.5-flash-lite');
  const raster = await readRaster(source);
  const { owners } = await separateRaster(raster, semantic);
  assert.equal(owners[5 * 180 + 5], 1);
  assert.equal(owners[40 * 180 + 70], 0);
  const cutout = await sharp(Buffer.from('<svg width="180" height="110"><rect x="20" y="10" width="50" height="40" fill="red"/></svg>')).png().toBuffer();
  const masks = await decompositionMasks(source, async (_url, init) => {
    assert.equal(JSON.parse(init.body).sync_mode, true);
    return Response.json({ images: [source, cutout].map(bytes => ({ url: 'data:image/png;base64,' + bytes.toString('base64') })) });
  });
  assert.equal(masks.length, 1);
  assert.equal(masks[0].left, 20 / 180);
});

test('flat jersey patterns recover with the semantic provider offline and repeated dots share a layer', async () => {
  const dots = Array.from({ length: 30 }, (_, i) => '<circle cx="' + (112 + (i % 6) * 8) +
    '" cy="' + (16 + Math.floor(i / 6) * 8) + '" r="2" fill="#ffffff"/>').join('');
  const source = await sharp(Buffer.from('<svg width="180" height="240"><rect width="180" height="240" fill="#15204c"/>' +
    '<path fill="#00bbf0" d="M0 10L100 0H140L0 55ZM20 240L180 132V164L72 240Z"/>' + dots + '</svg>')).png().toBuffer();
  const db = openJobStore(':memory:');
  try {
    const job = db.prepare('flat', 'Generated artwork', source, 180, 240, expiry());
    await runSeparation(db, 'flat', job.id, db.claim('flat', job.id), async () => []);
    const result = db.assets('flat', job.id), map = await readOwners(result.owners);
    assert.match(result.job.method, /flat artwork/);
    assert.ok(result.job.objects.length >= 3 && result.job.objects.length < 8);
    const dot = result.job.objects.find(o => /halftone/i.test(o.name));
    assert.ok(dot); assert.equal(map[16 * 180 + 112], dot.id); assert.equal(map[48 * 180 + 152], dot.id);
    const raster = await readRaster(source);
    const psd = readPsd(await buildObjectPsd({ raster, owners: map, objects: result.job.objects,
      review: result.job.review }), { useImageData: true });
    assert.deepEqual(paintLayers(psd.children, 180, 240), raster.data);
  } finally { db.close(); }
});

test('saved offsets and visibility control both the PSD layer records and the merged image', async () => {
  const width = 8, height = 3, data = Buffer.alloc(width * height * 4), owners = Buffer.alloc(width * height);
  for (let p = 0; p < owners.length; p++) {
    const ink = p % width < 2;
    owners[p] = ink ? 1 : 0;
    data.set(ink ? [255, 0, 0, 128] : [0, 0, 255, 255], p * 4);
  }
  const objects = [{ id: 0, name: 'Base', group: '' }, { id: 1, name: 'Logo', group: 'Graphics' }];
  const review = initialReview(objects); review[1].x = 3; review[1].y = -1;
  async function read() {
    return readPsd(await buildObjectPsd({ raster: { data, width, height }, review, objects, owners }), { useImageData: true });
  }
  const edited = await read(), child = edited.children.at(-1).children[0];
  assert.deepEqual([child.left, child.top, child.imageData.width, child.imageData.height], [3, -1, 2, 3]);
  const pixel = (psd, x, y) => [...psd.imageData.data.slice((y * width + x) * 4, (y * width + x) * 4 + 4)];
  assert.deepEqual(pixel(edited, 3, 0), [128, 0, 127, 255]);
  assert.equal(pixel(edited, 0, 0)[3], 0);
  review[1].hidden = true;
  const hidden = await read();
  assert.equal(hidden.children.at(-1).children[0].hidden, true);
  assert.deepEqual(pixel(hidden, 3, 0), [0, 0, 255, 255]);
  review[0].x = -10 * width;
  review[0].y = 7 * height;
  const outside = await read();
  const base = outside.children.find(layer => layer.name === 'Base');
  assert.deepEqual([base.left, base.top], [2 - 10 * width, 7 * height]);
  assert.deepEqual([...base.imageData.data.slice(0, 4)], [0, 0, 255, 255]);
  assert.ok(outside.imageData.data.every(pixel => pixel === 0));
  for (const x of [2 ** 31, 0.5, Infinity]) {
    assert.throws(() => validateReview([{ ...review[0], x }, review[1]], objects), /offset/);
  }
});

test('tint changes only the selected raster layer and preserves its source alpha and highlights', async () => {
  const objects = [{ id: 0, name: 'Paper', group: '' }, { id: 1, name: 'Emblem', group: '' }];
  const raster = { width: 4, height: 1, data: Buffer.from([16,36,44,255, 100,100,100,128, 255,255,255,255, 0,0,0,255]) };
  const review = initialReview(objects);
  review[1].tint = '#ff0000';
  const psd = readPsd(await buildObjectPsd({ raster, owners: Buffer.from([0,1,1,1]), objects, review }), { useImageData: true });
  assert.deepEqual([...psd.children[1].imageData.data], [16,36,44,255]);
  const ink = psd.children[2].imageData.data;
  assert.ok(ink[0] > ink[1] && ink[1] === ink[2]);
  assert.deepEqual([...ink.slice(3)], [128,255,255,255,255,0,0,0,255]);
  assert.throws(() => validateReview([review[0], { ...review[1], tint: 'red' }], objects), /tint/);
});
