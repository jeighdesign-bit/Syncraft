import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { initializeCanvas, readPsd } from 'ag-psd';
import { openJobStore } from '../src/lib/objectLayers/store.mjs';
import { upgradeRecoveredDesign } from '../src/lib/objectLayers/upgradeRecoveredDesign.mjs';
import { buildSheetPsd } from '../src/lib/objectLayers/photoshop.mjs';
import { readRaster } from '../src/lib/objectLayers/raster.mjs';
import { BACKGROUND_DESIGN } from '../src/lib/objectLayers/review.mjs';

initializeCanvas(() => { throw Error('Expected a pixel buffer'); }, (width, height) =>
  ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

test('scattered palette masks upgrade to whole multicolor objects without a second generation', async t => {
  const width = 180, height = 260;
  const source = await sharp(Buffer.from(`<svg width="180" height="260">
    <rect width="180" height="260" fill="#ede9e7"/>
    <path d="M0 0h80L0 44z M180 0h-80l80 44z" fill="#222"/>
    <path d="M0 4h58L0 15z M180 4h-58l58 11z" fill="#d9ac56"/>
    <rect x="108" y="55" width="21" height="22" fill="#222"/>
    <circle cx="119" cy="66" r="5" fill="#cf9a42"/>
    <path d="M151 219 Q134 186 127 144 Q150 151 151 183 Q144 135 158 113 Q172 142 153 181 Z" fill="#e4d5bd"/>
    <path d="M0 200q45 43 91 28t89-8v40H0z" fill="#222"/>
    <path d="M0 211q49 42 98 24t82-9" fill="none" stroke="#d9ac56" stroke-width="3"/>
  </svg>`)).png().toBuffer();
  const store = openJobStore(':memory:');
  t.after(() => store.close());
  const project = 'fragments';
  const job = store.prepare(project, 'Original', source, width, height, Date.now() + 90_000, 'vela');
  const empty = await sharp({ create: { width, height, channels: 4, background: '#00000000' } }).png().toBuffer();
  const base = { id: 0, group: '', name: 'Base artwork', width, height, left: 0, top: 0, image: source,
    wholeObjectsChecked: false, visibleDesignCutouts: true, retainedObjectCount: 5 };
  const fragment = { width, height, left: 0, top: 0, group: BACKGROUND_DESIGN, image: empty };
  const logo = { id: 3, name: 'Crest', group: 'Logos', width: 25, height: 26, left: 106, top: 53,
    image: await sharp(empty).extract({ left: 106, top: 53, width: 25, height: 26 }).png().toBuffer() };
  store.finishSheet(project, job.id, store.claim(project, job.id), [base,
    { ...fragment, id: 1, name: 'Design motif' }, { ...fragment, id: 2, name: 'Design motif 2' }, logo]);
  const upgraded = await upgradeRecoveredDesign(store, project, job.id);
  assert.notEqual(upgraded.id, job.id);
  assert.equal((await upgradeRecoveredDesign(store, project, job.id)).id, upgraded.id);
  assert.equal(upgraded.objects[0].retainedObjectCount, undefined);
  assert.deepEqual(new Set(upgraded.objects.map(p => p.name)), new Set([
    'Base artwork', 'Upper left border', 'Upper right border', 'Lower border', 'Right ornament', 'Crest',
  ]));
  const { parts } = store.assets(project, upgraded.id);
  const raster = await readRaster(source);
  async function composite(review) {
    const file = await buildSheetPsd({ raster, parts, objects: upgraded.objects, review });
    return Buffer.from(readPsd(file, { useImageData: true }).imageData.data);
  }
  assert.deepEqual(await composite(upgraded.review), raster.data);
  const moved = await composite(upgraded.review.map(row => row.name === 'Crest' ? { ...row, x: -40 } : row));
  const pixel = (data, x, y) => data.readUInt32LE((y * width + x) * 4);
  for (const x of [110, 119]) {
    assert.equal(pixel(moved, x, 66), pixel(raster.data, 80, 66));
    assert.equal(pixel(moved, x - 40, 66), pixel(raster.data, x, 66));
  }
  assert.deepEqual(store.assets(project, job.id).parts.at(-1).image, logo.image);
});
