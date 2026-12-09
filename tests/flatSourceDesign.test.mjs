import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { initializeCanvas, readPsd } from 'ag-psd';
import { separateFlatSourceDesign } from '../src/lib/objectLayers/flatSourceDesign.mjs';
import { buildSheetPsd } from '../src/lib/objectLayers/photoshop.mjs';
import { BACKGROUND_DESIGN, initialReview } from '../src/lib/objectLayers/review.mjs';

initializeCanvas(() => { throw new Error('Expected pixel data'); },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

const width = 288, height = 320, navy = [8, 24, 120, 255], cyan = [0, 204, 255, 255], white = [254, 254, 254, 255];
const png = (data, w = width, h = height) => sharp(data, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
const offset = (x, y) => (y * width + x) * 4;
const pixel = (data, x, y) => [...data.slice(offset(x, y), offset(x, y) + 4)];

test('a recovered single-ground base yields independent sweeps and one field of dots under existing layers', async () => {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const stripe = (x + y >= 70 && x + y < 90) || (x + y >= 415 && x + y < 444);
    const dot = x >= 172 && x < 240 && y >= 25 && y < 95 && x % 10 < 4 && y % 10 < 4;
    data.set(stripe ? cyan : dot ? white : navy, offset(x, y));
  }
  const image = await png(data);
  const parts = [
    { id: 0, name: 'Base artwork', left: 0, top: 0, width, height, image, detailImage: image, group: '', sourceRecovered: true },
    { id: 4, name: 'Existing graphic', group: BACKGROUND_DESIGN, left: 80, top: 100, width: 1, height: 1, image: await png(Buffer.from(cyan), 1, 1) },
    { id: 7, name: 'Logo', group: 'Logos', left: 155, top: 102, width: 1, height: 1, image: await png(Buffer.from(white), 1, 1) },
  ];
  const split = await separateFlatSourceDesign(parts);
  assert.equal(split.length, 6);
  assert.deepEqual(split.map(p => p.id), [0, 8, 9, 10, 4, 7]);
  assert.equal(split[0].sourceRecovered, true);
  assert.equal(split[0].visibleDesignCutouts, true);
  assert.equal(split[0].detailImage, undefined);
  assert.equal(split[0].name, 'Base color');
  assert.equal(split.at(-1), parts.at(-1));

  const raster = { data, width, height }, rows = initialReview(split);
  async function render(review) {
    const file = await buildSheetPsd({ raster, objects: split, parts: split, review });
    return readPsd(file, { useImageData: true });
  }
  const psd = await render(rows);
  const expected = Buffer.from(data);
  expected.set(cyan, offset(80, 100));
  expected.set(white, offset(155, 102));
  assert.deepEqual(Buffer.from(psd.imageData.data), expected);
  assert.equal(psd.children.find(p => p.name === BACKGROUND_DESIGN).children.length, 4);
  const dot = rows.find(row => row.name.startsWith('Halftone pattern'));
  assert.ok(dot);
  const moved = await render(rows.map(r => r === dot ? { ...r, x: 12 } : r));
  assert.deepEqual(pixel(moved.imageData.data, 180, 40), navy);
  assert.deepEqual(pixel(moved.imageData.data, 192, 40), white);
  assert.deepEqual(pixel(moved.imageData.data, 40, 40), cyan);
  const hidden = await render(rows.map(r => r.ids.includes(0) ? { ...r, designGroupHidden: true } : r));
  assert.deepEqual(pixel(hidden.imageData.data, 40, 40), navy);
  assert.deepEqual(pixel(hidden.imageData.data, 180, 40), navy);
  assert.deepEqual(pixel(hidden.imageData.data, 155, 102), white);
});

test('a blank or continuous-tone base stays intact', async () => {
  for (const textured of [false, true]) {
    const data = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      data.set(textured ? [Math.round(x * 255 / width), Math.round(y * 255 / height), (y + x) % 256, 255] : navy, offset(x, y));
    }
    const parts = [{ id: 0, name: 'Base artwork', left: 0, top: 0, width, height, image: await png(data) }];
    assert.equal(await separateFlatSourceDesign(parts), parts);
  }
});
