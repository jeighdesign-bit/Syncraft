import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeCanvas, readPsd } from 'ag-psd';
import sharp from 'sharp';
import { separateSourceDesign } from '../src/lib/objectLayers/sourceDesignLayers.mjs';
import { buildSheetPsd } from '../src/lib/objectLayers/photoshop.mjs';
import { BACKGROUND_DESIGN, initialReview } from '../src/lib/objectLayers/review.mjs';

initializeCanvas(() => { throw Error('Expected a pixel buffer'); }, (width, height) =>
  ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

const width = 180, height = 300;
const paper = [236, 236, 240], navy = [2, 28, 74], accent = [4, 184, 222];
async function jersey({ upperPattern = true, lowerPattern = true } = {}) {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const edge = Math.min(x, width - 1 - x);
    const division = 177 - x * .26 + Math.sin(x * .3) * 2;
    const print = (y + Math.round(6 * Math.cos(x / 8))) % 11 === 0;
    let color = y < division ? (print && upperPattern ? [216, 216, 225] : paper)
      : y < division + 8 ? accent : print && lowerPattern ? [2, 69, 121] : navy;
    const crown = Math.max(8, Math.round(width / 2 - y * 2.1));
    const rail = y < height * .54 ? 8 : 12;
    if (edge < Math.max(rail, crown)) {
      const stripe = ((x + y) % 9) < 3;
      color = stripe ? accent : y > height * .6 && y % 14 < 4 ? paper : navy;
    }
    data.set([...color, 255], (y * width + x) * 4);
  }
  const image = await sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
  return { data, parts: [{ id: 0, left: 0, top: 0, width, height, name: 'Base artwork', group: '', image }] };
}
async function draw(parts) {
  const picture = Buffer.alloc(width * height * 4);
  for (const part of parts) {
    const rgba = await sharp(part.image).ensureAlpha().raw().toBuffer();
    for (let y = 0; y < part.height; y++) for (let x = 0; x < part.width; x++) {
      const from = (y * part.width + x) * 4;
      const to = ((part.top + y) * width + part.left + x) * 4;
      const alpha = rgba[from + 3] / 255;
      for (let k = 0; k < 3; k++) picture[to + k] = Math.round(rgba[from + k] * alpha + picture[to + k] * (1 - alpha));
      picture[to + 3] = 255;
    }
  }
  return picture;
}
test('a framed two-field print keeps the visible panels intact and assigns each pixel to exactly one cutout', async () => {
  const { parts, data } = await jersey();
  const recovered = await separateSourceDesign(parts);
  assert.equal(recovered.length, 8);
  assert.equal(recovered[0].visibleDesignCutouts, true);
  assert.equal(recovered[0].name, 'Base color');
  assert.ok(recovered.slice(1).every(p => p.group === BACKGROUND_DESIGN));
  assert.deepEqual(recovered.slice(1, 4).map(p => p.name), ['Upper patterned panel', 'Lower patterned panel', 'Diagonal accent']);
  const coverage = new Uint8Array(width * height);
  for (const part of recovered.slice(1)) {
    const rgba = await sharp(part.image).raw().toBuffer();
    for (let y = 0; y < part.height; y++) for (let x = 0; x < part.width; x++) {
      const at = y * part.width + x;
      if (!rgba[4 * at + 3]) continue;
      const source = (y + part.top) * width + x + part.left;
      assert.equal(rgba.readUInt32LE(4 * at), data.readUInt32LE(4 * source));
      coverage[source]++;
    }
  }
  assert.ok(coverage.every(count => count === 1));
  assert.deepEqual(await draw(recovered), data);
  const base = await draw(recovered.slice(0, 1));
  assert.equal(new Set(new Uint32Array(base.buffer, base.byteOffset, width * height)).size, 1);
  for (const hidden of recovered.slice(1)) {
    assert.notDeepEqual(await draw(recovered.filter(p => p !== hidden)), data, hidden.name);
  }
});

test('opaque and partially transparent foreground ink leaves the underlying pattern whole when the panel moves', async () => {
  const { parts } = await jersey();
  const markPixels = Buffer.alloc(5 * 4 * 4);
  for (let i = 0; i < markPixels.length; i += 4) {
    markPixels.set([17, 17, 17, i % 12 ? 255 : 115], i);
  }
  const mark = { id: 17, left: 70, top: 80, width: 5, height: 4, name: 'Crest', group: 'Logos',
    image: await sharp(markPixels, { raw: { width: 5, height: 4, channels: 4 } }).png().toBuffer() };
  const background = await separateSourceDesign(parts);
  const result = await separateSourceDesign([...parts, mark]);
  assert.equal(result.at(-1), mark);
  assert.deepEqual(await draw(result), await draw([...parts, mark]));
  for (const [i, panel] of result.slice(1, -1).entries()) {
    assert.deepEqual(panel.image, background[i + 1].image, 'foreground alpha must never punch holes in a panel');
  }
  const upper = result.find(part => part.name === 'Upper patterned panel');
  const data = await sharp(upper.image).raw().toBuffer();
  for (let y = mark.top; y < mark.top + mark.height; y++) for (let x = mark.left; x < mark.left + mark.width; x++) {
    assert.equal(data[4 * ((y - upper.top) * upper.width + x - upper.left) + 3], 255);
  }
});

for (const [upperPattern, lowerPattern] of [[true, false], [false, true], [false, false]]) {
  test(`a framed print with upper pattern ${upperPattern} and lower pattern ${lowerPattern} retains only its actual inks`, async () => {
    const { parts, data } = await jersey({ upperPattern, lowerPattern });
    const layers = await separateSourceDesign(parts);
    const names = layers.map(layer => layer.name);
    assert.ok(names.includes('Diagonal accent'));
    assert.ok(names.includes('Left side border'));
    assert.equal(names.includes('Upper patterned panel'), upperPattern);
    assert.equal(names.includes('Lower patterned panel'), lowerPattern);
    assert.ok(layers.slice(1).every(layer => layer.group === BACKGROUND_DESIGN));
    assert.deepEqual(await draw(layers), data);

    if (!lowerPattern) {
      const exposed = await draw(layers.filter(layer => layer.name !== 'Left side border'));
      const offset = (250 * width + 3) * 4;
      assert.deepEqual([...exposed.subarray(offset, offset + 4)], [...paper, 255]);
    }
    if (!upperPattern && !lowerPattern) {
      const exposed = await draw(layers.filter(layer => layer.name !== 'Diagonal accent'));
      const x = 90;
      for (let y = 145; y < 168; y++) {
        const offset = (y * width + x) * 4;
        const rgb = [...exposed.subarray(offset, offset + 3)];
        assert.ok([paper, navy].some(color => color.every((v, i) => v === rgb[i])));
      }
    }
  });
}

test('a framed solid jersey exports its border and accent as individual Photoshop layers', async () => {
  const { parts, data } = await jersey({ upperPattern: false, lowerPattern: false });
  const layers = await separateSourceDesign(parts);
  const file = await buildSheetPsd({
    raster: { width, height, data }, parts: layers, objects: layers, review: initialReview(layers),
  });
  const psd = readPsd(file, { useImageData: true });
  const folder = psd.children.find(layer => layer.name === BACKGROUND_DESIGN);
  assert.deepEqual(folder.children.map(layer => layer.name), [
    'Upper panel', 'Lower panel', 'Diagonal accent', 'Left upper ornament', 'Right upper ornament',
    'Left side border', 'Right side border',
  ]);
  assert.deepEqual(Buffer.from(psd.imageData.data), data);
});

test('a solid design without a frame and a divider retains its original layers', async () => {
  const image = await sharp({create: {width, height, channels: 4, background: '#173e77'}}).png().toBuffer();
  const parts = [{id: 0, left: 0, top: 0, width, height, name: 'Base artwork', group: '', image}];
  assert.equal(await separateSourceDesign(parts), parts);
});
