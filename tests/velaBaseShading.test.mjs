import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { initializeCanvas, readPsd } from 'ag-psd';
import { assembleDirectLayers } from '../src/lib/objectLayers/velaLayerMap.mjs';
import { BACKGROUND_DESIGN, initialReview } from '../src/lib/objectLayers/review.mjs';
import { buildSheetPsd } from '../src/lib/objectLayers/photoshop.mjs';

initializeCanvas(() => { throw Error('Expected pixel data'); },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

const width = 96, height = 64;
function ground(gradient) {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const shade = gradient ? Math.round(6 * x / width) : 0;
    data.set([2, 29 + shade, 124 + shade, 255], (y * width + x) * 4);
  }
  return data;
}

test('subtle cloth shading remains on the base when a motif moves or hides', async () => {
  const plate = ground(true), data = Buffer.from(plate);
  const owners = new Uint8Array(width * height);
  for (let y = 16; y < 40; y++) for (let x = 20; x < 44; x++) {
    owners[y * width + x] = 1;
    data.set([248, 196, 30, 255], 4 * (y * width + x));
  }
  const source = await sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
  const parts = await assembleDirectLayers(source, data, plate, owners, width, height);
  assert.deepEqual(parts.map(p => p.group), ['', BACKGROUND_DESIGN]);
  const base = await sharp(parts[0].image).ensureAlpha().raw().toBuffer();
  assert.notEqual(base.readUInt32LE(0), base.readUInt32LE(4 * (width - 1)));
  const read = async rows => readPsd(await buildSheetPsd({
    raster: { width, height, data }, parts, objects: parts, review: rows,
  }), { useImageData: true });
  const rows = initialReview(parts);
  assert.deepEqual(Buffer.from((await read(rows)).imageData.data), data);
  const hidden = await read(rows.map(row => row.ids.includes(0) ? { ...row, designGroupHidden: true } : row));
  assert.deepEqual(Buffer.from(hidden.imageData.data), base);
  const moved = await read(rows.map(row => row.group === BACKGROUND_DESIGN ? { ...row, x: width } : row));
  assert.deepEqual(Buffer.from(moved.imageData.data), base);
});

test('an unsupported patterned plate contributes no speculative pixels in a design cutout', async () => {
  const owners = new Uint8Array(width * height);
  const original = ground(false);
  const plate = Buffer.from(original);
  const pattern = [[90, 18, 18, 255], [201, 142, 20, 255], [65, 180, 207, 255], [24, 40, 81, 255]];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = y * width + x;
    const ink = pattern[(x + y) % 4];
    const inside = x >= 12 && x < 52 && y >= 10 && y < 48;
    owners[p] = inside ? 1 : 0;
    original.set(inside ? [31, 37, 44, 255] : ink, 4 * p);
    plate.set(inside ? [255, 32, x * 4, 255] : ink, 4 * p);
  }
  const image = await sharp(original, { raw: { width, height, channels: 4 } }).png().toBuffer();
  const parts = await assembleDirectLayers(image, original, plate, owners, width, height);
  const base = await sharp(parts[0].image).ensureAlpha().raw().toBuffer();
  assert.equal(base[4 * (30 * width + 32) + 3], 0);
  const native = readPsd(await buildSheetPsd({ raster: { width, height, data: original },
    objects: parts, parts, review: initialReview(parts) }), { useImageData: true });
  assert.deepEqual(Buffer.from(native.imageData.data), original);
});
