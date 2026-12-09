import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { renderSheetImage } from '../src/lib/objectLayers/sheetOutput.mjs';

test('upscaling a cutout preserves its ink color across transparent edges', async () => {
  const width = 24, height = 12;
  const source = Buffer.alloc(width * height * 4);
  const ink = [15, 50, 156];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Bright hidden RGB is common in PNGs saved on a white matte.
      source.set(x >= 7 && x < 16 ? [...ink, 255] : [255, 255, 255, 0], (y * width + x) * 4);
    }
  }
  const png = await sharp(source, { raw: { width, height, channels: 4 } }).png().toBuffer();
  const enlarged = await renderSheetImage(png, width * 2, height * 2);
  const pixels = await sharp(enlarged).ensureAlpha().raw().toBuffer();
  let translucent = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3];
    if (!alpha) continue;
    if (alpha < 255) translucent++;
    for (const [channel, value] of ink.entries()) assert.ok(Math.abs(pixels[i + channel] - value) <= 1);
  }
  assert.ok(translucent > 0, 'the scaled contour should retain antialiasing');
  assert.equal(pixels[3], 0);
});
