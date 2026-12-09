import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { decodeLayerMap, layerPalette } from '../src/lib/objectLayers/velaLayerMap.mjs';
import { recoverDesignMotifs } from '../src/lib/objectLayers/velaDecorations.mjs';

const width = 320, height = 400, blue = [8, 24, 120, 255];
const slots = layerPalette[0].colors.map((_, i) => i + 1);
const pixel = (x, y) => y * width + x;

async function patternedPrint() {
  const data = Buffer.alloc(width * height * 4);
  const shirt = (x, y, color) => data.set(color, pixel(x, y) * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const band = x + y;
    shirt(x, y, band >= 80 && band < 103 ? [255, 194, 0, 255] :
      band >= 190 && band < 216 ? [0, 204, 255, 255] :
      band >= 530 && band < 550 ? [250, 249, 242, 255] :
      band >= 620 && band < 643 ? [0, 204, 255, 255] : blue);
  }
  for (let x = 230; x < 300; x += 11) for (let y = 30; y < 98; y += 11) {
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      if (dx * dx + dy * dy <= 5) shirt(x + dx, y + dy, [250, 249, 242, 255]);
    }
  }
  // An angular logo in the center must not become background decoration.
  for (let y = 155; y < 188; y++) for (let x = 120; x < 145; x++) {
    if (x < 125 || (y > 168 && y < 174)) shirt(x, y, [255, 194, 0, 255]);
  }
  shirt(51, 55, [255, 194, 0, 255]); // One detached fringe pixel beside the upper sweep.
  const source = await sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
  return { data, source };
}

test('an unmarked flat print yields four distinct sweeps and one full halftone field', async () => {
  const { data, source } = await patternedPrint();
  const plate = Buffer.from(data), owners = new Uint8Array(width * height);
  const names = await recoverDesignMotifs(source, data, plate, owners, width, height, slots);
  const stripes = [[40, 50], [100, 100], [260, 280], [290, 340]];
  assert.equal(new Set(stripes.map(([x, y]) => owners[pixel(x, y)])).size, 4);
  for (const [x,y] of stripes) {
    const p = pixel(x, y);
    assert.match(names.get(owners[p]), /^Accent sweep/);
    assert.deepEqual([...plate.subarray(p * 4, p * 4 + 4)], blue);
  }
  assert.match(names.get(owners[pixel(230, 30)]), /^Halftone pattern/);
  assert.equal(owners[pixel(230, 30)], owners[pixel(296, 96)]);
  assert.equal(owners[pixel(121, 162)], 0);
  assert.equal(owners[pixel(51, 55)], owners[pixel(40, 50)]);
  const fringe = pixel(51, 55) * 4;
  assert.deepEqual([...plate.subarray(fringe, fringe + 4)], blue);
});

test('separate registrations survive and disconnected sweeps sharing one VELA color can split', async () => {
  const { data, source } = await patternedPrint();
  const owners = new Uint8Array(width * height);
  const graphic = slots.length + 1, text = slots.length + layerPalette[1].colors.length + 1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const b = x + y, p = pixel(x, y);
    if ((b >= 190 && b < 216) || (b >= 620 && b < 643)) owners[p] = slots[0];
    if (y >= 155 && y < 188 && x >= 120 && x < 145) owners[p] = text;
  }
  owners[pixel(125, 75)] = graphic; // Old VELA mask overlaps registered cyan ink.
  owners[pixel(110, 90)] = text;    // Text ownership always takes precedence.
  const plate = Buffer.from(data);
  await recoverDesignMotifs(source, data, plate, owners, width, height, slots, [graphic]);
  assert.notEqual(owners[pixel(100, 100)], owners[pixel(290, 340)]);
  assert.equal(owners[pixel(125, 75)], owners[pixel(100, 100)]);
  assert.equal(owners[pixel(110, 90)], text);
  assert.equal(owners[pixel(121, 162)], text);
});

test('background design has distinct registered colors beyond the former three choices', () => {
  const colors = layerPalette[0].colors;
  const map = Buffer.alloc(colors.length * 10 * 12 * 4);
  for (let y = 0; y < 12; y++) for (let x = 0; x < colors.length * 10; x++) {
    const color = parseInt(colors[Math.floor(x / 10)].slice(1), 16);
    map.set([color >> 16, color >> 8 & 255, color & 255, 255], (y * colors.length * 10 + x) * 4);
  }
  assert.ok(colors.length > 10);
  assert.deepEqual([...new Set(decodeLayerMap(map, colors.length * 10))], slots);
});

test('one clear sweep or field survives an empty VELA map while a smooth gradient stays on the base', async () => {
  for (const kind of ['sweep', 'dots', 'gradient']) {
    const data = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const stripe = x + y >= 175 && x + y < 201;
      const field = x > 70 && x < 175 && y > 90 && y < 190 && x % 12 < 4 && y % 12 < 4;
      const color = (kind === 'sweep' && stripe) || (kind === 'dots' && field) ? [0, 204, 255, 255] :
        kind === 'gradient' ? [8, 24, 110 + Math.round(22 * y / height), 255] : blue;
      data.set(color, pixel(x,y) * 4);
    }
    const source = await sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
    const plate = Buffer.from(data), owners = new Uint8Array(width * height);
    const names = await recoverDesignMotifs(source, data, plate, owners, width, height, slots);
    assert.equal(names.size, kind === 'gradient' ? 0 : 1, kind);
    if (kind === 'gradient') assert.deepEqual(plate, data);
    else {
      const point = kind === 'sweep' ? pixel(90,100) : pixel(84,96);
      assert.ok(owners[point], kind);
      assert.deepEqual([...plate.slice(point * 4, point * 4 + 4)], blue);
    }
  }
});
