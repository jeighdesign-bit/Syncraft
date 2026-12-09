import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { recoverSourceLayers } from '../src/lib/objectLayers/sourceRecovery.mjs';
import { readRaster } from '../src/lib/objectLayers/raster.mjs';
import { recoverInsetGraphics } from '../src/lib/objectLayers/wholeObjects.mjs';

const width = 200, height = 160;

test('a lettered emblem close to edge trim moves as one registered cutout', async () => {
  const w = 320, h = 240, data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const trim = x < 50 || x >= w - 50;
    const emblem = Math.hypot(x - 108, y - 98) < 52;
    const letters = y >= 152 && y < 166 && x >= 74 && x < 142 && (x - 74) % 10 < 8;
    const rgb = trim ? [20, 55, 38] : emblem || letters ? [163, 43, 28] : [169, 217, 36];
    data.set([...rgb, 255], (y * w + x) * 4);
  }
  const source = await sharp(data, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
  const parts = await recoverInsetGraphics(source, await readRaster(source), [[168, 216, 40]]);
  assert.equal(parts.length, 2);
  const base = (await readRaster(parts[0].image)).data, mark = parts[1];
  for (const [x, y] of [[108, 98], [75, 156]]) {
    assert.deepEqual([...base.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)], [169, 217, 36, 255]);
  }
  assert.ok(mark.left >= 50);
  const composed = await sharp(parts[0].image).composite([{ input: mark.image, top: mark.top, left: mark.left }]).raw().toBuffer();
  assert.deepEqual(composed, data);
});
const encode = data => sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();

test('a pale printed badge keeps its face and a neighboring open ring keeps the patterned ground through it', async () => {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const band = (x + y) % 11 < 3 ? 7 : 0;
    let rgb = [229 - band, 220 - band, 211 - band];
    for (const cx of [58, 143]) {
      const radius = Math.hypot(x - cx, y - 75);
      if (radius < 21 && cx === 58) rgb = [247, 241, 234];
      if (radius >= 21 && radius < 24) rgb = [20, 17, 15];
    }
    data.set([...rgb,255], (y * width + x) * 4);
  }
  const [base, ...marks] = await recoverSourceLayers(await encode(data), null, { intactPrint: true });
  assert.equal(marks.length, 2);
  for (const cx of [58,143]) {
    const part = marks.find(p => p.left <= cx && p.left + p.width > cx);
    const raster = await readRaster(part.image);
    const at = ((75 - part.top) * part.width + cx - part.left) * 4;
    if (cx === 58) assert.deepEqual([...raster.data.subarray(at, at+4)], [247,241,234,255]);
    else assert.equal(raster.data[at+3], 0);
  }
  assert.ok((await readRaster(base.image)).data[(75 * width + 58) * 4] < 235);
});
function makeArt() {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const tone = 235 - ((Math.floor(Math.hypot(x - 65, y + 30)) % 10 === 0) ? 11 : 0);
    const at = (y * width + x) * 4;
    data.set(y >= 121 ? [15, 28, 83, 255] : [tone, tone, tone + 1, 255], at);
    const d = Math.hypot(x - 130, y - 65);
    if (d >= 12 && d < 20) data.set([10, 54, 88, 255], at);
    if (d >= 20 && d < 21) data.set([Math.round((tone + 10) / 2), Math.round((tone + 54) / 2), Math.round((tone + 89) / 2), 255], at);
    if (x >= 28 && x < 52 && y >= 35 && y < 61 && ((x - 28) < 5 || y < 40)) data.set([5, 19, 55, 255], at);
  }
  return data;
}

test('source recovery keeps whole detached marks editable and keeps the faint pattern on the repaired cloth', async () => {
  const data = makeArt();
  const [base, ...layers] = await recoverSourceLayers(await encode(data), {
    items: [{ group: 'Logos', name: 'Club crest', box: [545, 275, 760, 545] }],
  });
  assert.ok(base.sourceRecovered);
  const marks = layers.filter(part => part.group !== 'Background Design');
  assert.equal(marks.length, 2);
  assert.ok(layers.some(part => part.group === 'Background Design'));
  const ring = marks.find(p => p.name === 'Club crest');
  assert.equal(ring.group, 'Logos');
  const foreground = await readRaster(ring.image), ground = await readRaster(base.image);
  const ink = (x,y) => (y - ring.top) * ring.width * 4 + (x - ring.left) * 4;
  for (const [x,y] of [[130,65],[124,60],[133,67],[110,45]]) {
    assert.equal(foreground.data[ink(x,y) + 3], 0, 'counters and nearby cloth remain transparent on a moved mark');
  }
  assert.ok(ground.data[(65 * width + 145) * 4] > 210, 'hiding the ring reveals the light field');
  const aa = ink(150,65);
  assert.ok(foreground.data[aa + 3] >= 90 && foreground.data[aa + 3] <= 165);
  assert.ok(foreground.data[aa] < 35, 'a dark antialiased contour keeps its ink when moved to black');
  for (let y = 44; y <= 86; y++) for (let x = 109; x <= 151; x++) {
    const p = (y * width + x) * 4;
    if (data[p] > 180) continue;
    const at = ink(x, y), alpha = foreground.data[at + 3] / 255;
    for (let k = 0; k < 3; k++) {
      assert.equal(Math.round(foreground.data[at + k] * alpha + ground.data[p + k] * (1 - alpha)), data[p + k]);
    }
  }
  const composed = await sharp(base.image).composite(layers.map(p => ({ input: p.image, left: p.left, top: p.top }))).raw().toBuffer();
  let difference = 0;
  for (let i = 0; i < data.length; i += 4) {
    const delta = Math.max(...[0,1,2].map(k => Math.abs(data[i+k] - composed[i+k])));
    difference += delta;
    if (i >= 121 * width * 4) assert.equal(delta, 0, 'the edge-to-edge panel remains exact');
    assert.ok(delta < 16);
  }
  assert.ok(difference / (width * height) < .5);
});

test('source recovery declines a blank field, transparent source and edge-to-edge panels', async () => {
  for (const make of [
    () => [230, 230, 230, 255],
    () => [30, 40, 90, 0],
    x => x < width / 2 ? [20, 30, 80, 255] : [224, 230, 243, 255],
  ]) {
    const pixels = Buffer.alloc(width * height * 4);
    for (let p = 0; p < width * height; p++) pixels.set(make(p % width), p * 4);
    assert.equal(await recoverSourceLayers(await encode(pixels)), null);
  }
});

test('a flat jersey with only a diagonal background stripe can recover without any text or logo', async () => {
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const stripe = x + y >= 95 && x + y < 109;
    pixels.set(stripe ? [0, 204, 255, 255] : [8, 24, 120, 255], (y * width + x) * 4);
  }
  const [base, ...layers] = await recoverSourceLayers(await encode(pixels));
  assert.equal(base.sourceDesignChecked, true);
  assert.deepEqual(layers.map(layer => layer.group), ['Background Design']);
  const ground = await readRaster(base.image);
  assert.deepEqual([...ground.data.subarray(101 * 4, 102 * 4)], [8, 24, 120, 255]);
});
