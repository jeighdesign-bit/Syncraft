import assert from 'node:assert/strict';
import test from 'node:test';
import { initializeCanvas, readPsd } from 'ag-psd';
import sharp from 'sharp';
import { buildSheetPsd, buildUpscaledSheetPsd, renderToolSource, upscaledSheetDocument } from '../src/lib/objectLayers/photoshop.mjs';
import { readRaster } from '../src/lib/objectLayers/raster.mjs';
import { initialReview } from '../src/lib/objectLayers/review.mjs';

initializeCanvas(() => { throw Error('Expected a pixel buffer'); }, (width, height) =>
  ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

const width = 25, height = 20;
const blue = [17, 39, 115, 255], cyan = [0, 182, 230, 255], white = [255, 255, 255, 255];
const yellow = [255, 208, 0, 255], red = [196, 36, 50, 255];

async function composition() {
  // Include the previous folder spelling and a nonadjacent design child, as may
  // occur when opening a saved review or assigning a layer to a different folder.
  const specs = [
    ['Blue base', 'Background design', 0, 0, width, height, blue],
    ['Side band', 'Background design', 2, 4, 4, 10, cyan],
    ['Club', 'Text', 10, 3, 5, 4, white],
    ['Trim', 'Background Design', 7, 4, 13, 2, yellow],
    ['18', 'Numbers', 17, 9, 4, 6, red],
  ];
  const parts = await Promise.all(specs.map(async ([name, group, left, top, w, h, color], id) => {
    const [r, g, b] = color;
    const image = await sharp({ create: { width: w, height: h, channels: 4, background: { r, g, b, alpha: 1 } } })
      .png().toBuffer();
    return { id, name, group, left, top, width: w, height: h, image };
  }));
  const source = await sharp(parts[0].image).composite([1, 3, 2, 4].map(id => ({
    input: parts[id].image, left: parts[id].left, top: parts[id].top,
  }))).png().toBuffer();
  const objects = parts.map(({ image, ...record }) => record);
  return { parts, source, raster: await readRaster(source), objects, review: initialReview(objects) };
}

for (const scale of [1, 2]) {
  test(`tool handoff at ${scale}x preserves visible composition, isolated objects and design folders`, async () => {
    const input = await composition();
    input.review[2].x = -40;
    input.review[3].hidden = true;
    const doc = scale === 1 ? input : await upscaledSheetDocument({
      job: { width, height, objects: input.objects, review: input.review }, source: input.source, parts: input.parts,
    }, scale);
    const render = async target => readRaster(await renderToolSource(doc, target, scale));
    const frame = await render('composition');
    const exported = readPsd(await buildSheetPsd(doc, scale), { useImageData: true });
    assert.deepEqual(frame.data, Buffer.from(exported.imageData.data));
    const text = await render('2');
    assert.deepEqual([text.width, text.height], [5 * scale, 4 * scale]);
    assert.deepEqual([...text.data.subarray(0, 4)], white);
    const group = await render('Background Design');
    assert.deepEqual([group.width, group.height], [4 * scale, 10 * scale]);
    assert.deepEqual([...group.data.subarray(0, 4)], cyan);
    await assert.rejects(render('3'), /visible layer/);
  });

  test(`PSD at ${scale}x exports a root base, independently editable design children and separate type folders`, async () => {
    const input = await composition();
    async function document(review) {
      const file = scale === 1 ? await buildSheetPsd({ ...input, review }) :
        await buildUpscaledSheetPsd({ ...input, job: { width, height, objects: input.objects, review } }, scale);
      return readPsd(file, { useImageData: true });
    }
    function sample(doc, x, y) {
      const offset = (y * scale * doc.width + x * scale) * 4;
      return Array.from(doc.imageData.data.subarray(offset, offset + 4));
    }
    const original = await document(input.review);
    assert.deepEqual(original.children.map(layer => layer.name),
      ['Original artwork (reference)', 'Blue base', 'Background Design', 'Text', 'Numbers']);
    assert.equal(original.children[0].hidden, true);
    assert.equal(original.children[1].children, undefined);
    const folder = original.children[2];
    assert.deepEqual(folder.children.map(child => child.name), ['Side band', 'Trim']);
    assert.equal(folder.blendMode, 'pass through');
    assert.ok(folder.children.every(child => !!child.imageData && !child.hidden));
    assert.deepEqual(sample(original, 11, 5), white);
    if (scale === 1) assert.deepEqual(Buffer.from(original.imageData.data), input.raster.data);

    const translated = input.review.map(row => [1, 3].includes(row.ids[0]) ? { ...row, x: 2, y: 3 } : row);
    const moved = await document(translated);
    const bounds = layers => layers.map(({ left, top }) => [left, top]);
    assert.deepEqual(bounds(moved.children[2].children), [[4 * scale, 7 * scale], [9 * scale, 7 * scale]]);
    assert.deepEqual(bounds([moved.children[1], moved.children[3].children[0]]), [[0, 0], [10 * scale, 3 * scale]]);
    assert.deepEqual(sample(moved, 3, 6), blue);
    assert.deepEqual(sample(moved, 6, 9), cyan);
    assert.deepEqual(sample(moved, 11, 8), yellow);

    const childHidden = input.review.map(row => row.ids[0] === 1 ? { ...row, hidden: true } : row);
    const hidden = await document(childHidden);
    assert.deepEqual(sample(hidden, 4, 9), blue);
    assert.deepEqual(sample(hidden, 18, 5), yellow);

    const groupOff = await document(childHidden.map(row => row.ids[0] === 0 ? { ...row, designGroupHidden: true } : row));
    assert.equal(groupOff.children[2].hidden, true);
    assert.deepEqual(groupOff.children[2].children.map(child => !!child.hidden), [true, false]);
    assert.deepEqual(sample(groupOff, 18, 5), blue);
    assert.deepEqual(sample(groupOff, 11, 5), white);
    assert.deepEqual(sample(groupOff, 19, 12), red);
  });
}
