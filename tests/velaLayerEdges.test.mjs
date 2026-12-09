import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { initializeCanvas, readPsd } from 'ag-psd';
import { assembleDirectLayers, layerPalette } from '../src/lib/objectLayers/velaLayerMap.mjs';
import { buildSheetPsd } from '../src/lib/objectLayers/photoshop.mjs';
import { initialReview } from '../src/lib/objectLayers/review.mjs';

initializeCanvas(() => { throw Error('Expected pixel data'); }, (width, height) =>
  ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

test('hiding or moving a white ball reveals a clean blue ground and preserves nearby white design ink', async () => {
  const width = 100, height = 80, bg = [4, 31, 128, 255];
  const original = Buffer.alloc(width * height * 4), plate = Buffer.alloc(original.length);
  const owners = new Uint8Array(width * height);
  const owner = layerPalette.slice(0, layerPalette.findIndex(role => role.group === 'Graphics'))
    .reduce((count, role) => count + role.colors.length, 1);
  const px = (x, y) => (y * width + x) * 4;
  const blue = Buffer.from(bg), white = Buffer.from([255, 255, 255, 255]);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const d = Math.hypot(x - 46, y - 36);
    const alpha = Math.min(1, Math.max(0, 19.85 - d));
    const i = px(x, y);
    const color = bg.map((v, k) => k === 3 ? 255 : Math.round(v + (255 - v) * alpha));
    original.set(color, i);
    // Deliberately miss the thin source outline and leave a resampling
    // halo and a full-strength white speck on the model's clean plate.
    owners[i / 4] = d <= 18.4 ? owner : 0;
    plate.set(d > 17 && alpha ? bg.map((v, k) => Math.round(v + (color[k] - v) * .55)) : bg, i);
    if (d < 5) {
      // The provider also mistakes a low-contrast patch inside this object
      // for the blue base. Moving the ball should lift that shading too.
      original.set([12, 38, 147, 255], i);
      plate.set([12, 38, 147, 255], i);
      owners[i / 4] = 0;
    }
  }
  plate.set(white, px(53, 35));
  original.set(white, px(71, 36)); plate.set(white, px(71, 36));
  const image = await sharp(original, { raw: { width, height, channels: 4 } }).png().toBuffer();
  const parts = await assembleDirectLayers(image, original, plate, owners, width, height);
  const data = { raster: { width, height, data: original }, parts, objects: parts };
  const review = initialReview(parts);
  const exportPixels = async rows => Buffer.from(readPsd(await buildSheetPsd({ ...data, review: rows }), { useImageData: true }).imageData.data);
  assert.deepEqual(await exportPixels(review), original);
  const hidden = await exportPixels(review.map(row => row.ids[0] ? { ...row, hidden: true } : row));
  const moved = await exportPixels(review.map(row => row.ids[0] ? { ...row, x: 45 } : row));
  for (const output of [hidden, moved]) {
    for (let y = 15; y <= 57; y++) for (let x = 25; x <= 67; x++) {
      assert.deepEqual(output.subarray(px(x, y), px(x, y) + 4), blue, `Unclean ground at ${x},${y}`);
    }
  }
  assert.deepEqual(hidden.subarray(px(71, 36), px(71, 36) + 4), white);
  const part = parts[1], ink = await sharp(part.image).ensureAlpha().raw().toBuffer();
  const edge = ((36 - part.top) * part.width + 65 - part.left) * 4;
  assert.ok(ink[edge + 3] > 0 && ink[edge + 3] < 255, 'the outer white edge should be antialiased');
  assert.ok(Math.min(...ink.subarray(edge, edge + 3)) >= 250, 'the blue matte should be removed from the white ink');
});
