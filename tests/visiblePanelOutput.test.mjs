import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { initializeCanvas, readPsd } from 'ag-psd';
import { renderSheetImage } from '../src/lib/objectLayers/sheetOutput.mjs';
import { buildUpscaledSheetPsd } from '../src/lib/objectLayers/photoshop.mjs';
import { BACKGROUND_DESIGN, initialReview } from '../src/lib/objectLayers/review.mjs';

initializeCanvas(() => { throw Error('Expected pixel data'); },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

test('visible panel boundaries retain one owner at 2× in the preview and in the layered PSD', async () => {
  const size = 12, out = size * 2;
  const png = rgba => sharp(rgba, { raw: { width: size, height: size, channels: 4 } }).png().toBuffer();
  const sourceData = Buffer.alloc(size * size * 4);
  const panels = [Buffer.alloc(sourceData.length), Buffer.alloc(sourceData.length)];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const at = (y * size + x) * 4;
    const color = [0, 32, x < 4 ? 48 : 160, 255];
    sourceData.set(color, at);
    panels[Number(x + y >= size)].set(color, at);
  }
  const shape = { top: 0, left: 0, width: size, height: size };
  const base = { ...shape, id: 0, name: 'Base color', group: '', image: await png(Buffer.alloc(sourceData.length, 255)) };
  const parts = [base];
  for (const [i, data] of panels.entries()) {
    parts.push({ ...shape, id: i + 1, name: 'Panel ' + i, group: BACKGROUND_DESIGN, visiblePanel: true, image: await png(data) });
  }
  const frames = await Promise.all(parts.slice(1).map(async part => {
    const preview = await renderSheetImage(part.image, out, out, part);
    return sharp(preview).raw().toBuffer();
  }));
  for (let y = 0; y < out; y++) for (let x = 0; x < out; x++) {
    const at = (y * out + x) * 4 + 3, owner = Number((x >> 1) + (y >> 1) >= size);
    assert.equal(frames[owner][at], 255);
    assert.equal(frames[1 - owner][at], 0);
  }
  const interpolated = frames[0].some((v, i) => i % 4 === 2 && v > 48 && v < 160);
  assert.ok(interpolated, 'colors inside the visible panel still interpolate');
  const source = await png(sourceData);
  const file = await buildUpscaledSheetPsd({
    source, parts, job: { width: size, height: size, objects: parts, review: initialReview(parts) },
  }, 2);
  const doc = readPsd(file, { useImageData: true });
  const folder = doc.children.find(child => child.name === BACKGROUND_DESIGN);
  for (const [i, layer] of folder.children.entries()) {
    assert.deepEqual(Buffer.from(layer.imageData.data), frames[i]);
  }
  for (let p = 0; p < out * out; p++) assert.equal(doc.imageData.data[p * 4], 0, 'white base cannot leak through a cut line');
});
