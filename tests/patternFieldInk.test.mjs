import assert from 'node:assert/strict';
import test from 'node:test';
import { surfaceInk } from '../src/lib/objectLayers/patternFieldInk.mjs';

const rgb = (r, g = r, b = r) => ((255 << 24) | b << 16 | g << 8 | r) >>> 0;
const composite = (ink, ground, alpha) => Math.round((ink * alpha + ground * (255 - alpha)) / 255);

test('all 8-bit tones recompose exactly with the least alpha, including near saturated channels', () => {
  for (let ground = 0; ground <= 255; ground++) for (let tone = 0; tone <= 255; tone++) {
    const ink = surfaceInk(rgb(tone), rgb(ground)), alpha = ink >>> 24;
    assert.equal(composite(ink & 255, ground, alpha), tone);
    if (tone === ground) assert.equal(ink, 0);
    else if (tone > ground) assert.ok(composite(255, ground, alpha - 1) < tone);
    else assert.ok(composite(0, ground, alpha - 1) > tone);
  }
});

test('fine colored strokes retain their hue on light and dark fields, with true transparency between strokes', () => {
  for (const [field, mark] of [
    [rgb(236, 235, 239), rgb(222, 223, 233)],
    [rgb(13, 29, 65), rgb(21, 39, 80)],
    [rgb(247, 11, 124), rgb(248, 9, 128)],
  ]) {
    assert.equal(surfaceInk(field, field), 0);
    const ink = surfaceInk(mark, field), alpha = ink >>> 24;
    assert.ok(alpha > 0 && alpha < 50);
    for (let shift = 0; shift < 24; shift += 8) {
      assert.equal(composite((ink >>> shift) & 255, (field >>> shift) & 255, alpha), (mark >>> shift) & 255);
    }
  }
});
