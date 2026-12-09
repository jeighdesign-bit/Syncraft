import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { initializeCanvas, readPsd } from 'ag-psd';
import { buildSheetPsd } from '../src/lib/objectLayers/photoshop.mjs';
import { initialReview } from '../src/lib/objectLayers/review.mjs';
import { assembleDirectLayers, layerPalette } from '../src/lib/objectLayers/velaLayerMap.mjs';

initializeCanvas(() => { throw Error('Expected raw pixels'); },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

async function print({ gradient = false, shifted = false, blank = false, mixed = false } = {}) {
  const width = 90, height = 54;
  const ground = Buffer.alloc(width * height * 4), plate = Buffer.alloc(ground.length);
  const owners = new Uint8Array(width * height);
  const slot = group => layerPalette.flatMap(role => role.colors.map(() => role.group)).indexOf(group) + 1;
  for (let p = 0; p < owners.length; p++) {
    const x = p % width, y = Math.floor(p / width);
    const level = gradient ? Math.floor((x + y) / 7) : 0;
    ground.set([10 + level, 40 + level, 110 + level, 255], p * 4);
    plate.set([161, 180, 190, 255], p * 4);
  }
  const original = Buffer.from(ground);
  for (let y = 9; y < 32; y++) for (let x = 12; x < 27; x++) {
    if (x >= 16 && x < 23 && y >= 13 && y < 28) continue;
    const p = y * width + x;
    original.set([250, 248, 224, 255], p * 4);
    if (!blank) owners[shifted ? p + 7 : p] = slot('Numbers');
  }
  if (mixed) {
    for (let y = 8; y < 25; y++) for (let x = 50; x < 68; x++) {
      // A rectangular mask loosely surrounds a smaller mark.
      const p = y * width + x;
      if (x >= 52 && x < 65 && y >= 12 && y < 20) original.set([45, 32, 190, 255], p * 4);
      owners[p] = slot('Logos');
    }
  }
  const source = await sharp(original, { raw: { width, height, channels: 4 } }).png().toBuffer();
  const parts = await assembleDirectLayers(source, original, plate, owners, width, height);
  const composite = async rows => {
    const file = await buildSheetPsd({ raster: { width, height, data: original }, parts, objects: parts, review: rows });
    return Buffer.from(readPsd(file, { useImageData: true }).imageData.data);
  };
  return { original, ground, width, parts, composite };
}

test('a recolored VELA plate retains registered ink with its original holes and a clean native ground', async () => {
  const { parts, composite, original, ground, width } = await print();
  assert.deepEqual(parts.map(part => part.group), ['', 'Numbers']);
  const rows = initialReview(parts);
  assert.deepEqual(await composite(rows), original);
  assert.deepEqual(await composite(rows.map(row => row.group === 'Numbers' ? { ...row, hidden: true } : row)), ground);
  const moved = await composite(rows.map(row => row.group === 'Numbers' ? { ...row, x: 22 } : row));
  const oldPixel = (10 * width + 12) * 4, movedPixel = oldPixel + 22 * 4;
  assert.equal(moved.readUInt32LE(oldPixel), ground.readUInt32LE(oldPixel));
  assert.equal(moved.readUInt32LE(movedPixel), original.readUInt32LE(oldPixel));
});

test('local ground recovery follows a gentle gradient and leaves unverified graphics on the source', async () => {
  const { parts, composite, original, ground, width } = await print({ gradient: true, mixed: true });
  assert.deepEqual(parts.map(part => part.group), ['', 'Numbers']);
  assert.equal(parts[0].retainedObjectCount, 1);
  const rows = initialReview(parts);
  assert.deepEqual(await composite(rows), original);
  const hidden = await composite(rows.map(row => row.group === 'Numbers' ? { ...row, hidden: true } : row));
  for (let i = 0; i < hidden.length; i += 4) {
    const x = (i / 4) % width, y = Math.floor(i / 4 / width);
    if (x >= 12 && x < 27 && y >= 9 && y < 32) {
      assert.ok(Math.abs(hidden[i] - ground[i]) <= 3);
    } else {
      assert.equal(hidden.readUInt32LE(i), original.readUInt32LE(i));
    }
  }
});

test('an unrelated plate with a shifted silhouette or blank mask cannot create a credible extraction', async () => {
  for (const options of [{ shifted: true }, { blank: true }]) {
    await assert.rejects(print(options), { code: 'VELA_UNREGISTERED_SHEET' });
  }
});
