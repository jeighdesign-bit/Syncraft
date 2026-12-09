import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { readCompositionSheet } from '../src/lib/objectLayers/registeredObjects.mjs';
import { readInsetCards } from '../src/lib/objectLayers/insetCards.mjs';
import { composeNativeGround } from '../src/lib/objectLayers/photoshop.mjs';

const logo = '<path fill="#143b92" d="M0 0h75v20H25v25h35v20H25v35H0z"/>';
const png = svg => sharp(Buffer.from(svg)).png().toBuffer();
const sheet = () => png('<svg xmlns="http://www.w3.org/2000/svg" width="2048" height="2048">' +
  '<rect width="2048" height="2048" fill="magenta"/><path fill="#808080" d="M30 22h964v35H30z"/>' +
  '<rect x="30" y="65" width="964" height="929" fill="ivory"/><path fill="yellow" d="M1054 22h964v35h-964z"/>' +
  '<g transform="translate(1210 190) scale(7)">'+logo+'<circle cx="12" cy="12" r="5" fill="lime"/></g></svg>');
const source = repeated => png('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="420">' +
  '<rect width="320" height="420" fill="ivory"/><g transform="translate(88 92)">'+logo+'<rect x="42" y="28" width="8" height="8" fill="orange"/></g>' +
  (repeated ? '<g transform="translate(174 262)">'+logo+'</g>' : '')+'</svg>');

test('inset cards place the generated ink and transparency at the matched source position', async () => {
  const hd = await source(false);
  const parts = await readCompositionSheet(hd, await sheet(), [255,0,255]);
  const part = parts.find(p => p.group === 'Logos');
  assert.ok(part && part.left <= 88 && part.top <= 92 && part.left + part.width >= 162);
  const pixels = await sharp(part.image).ensureAlpha().raw().toBuffer();
  const sample = (x, y) => Array.from(pixels.subarray((y * part.width + x) * 4, (y * part.width + x) * 4 + 4));
  assert.deepEqual(sample(12, 12), [0, 255, 0, 255]);
  assert.equal(sample(46, 32)[3], 0);
  const exposed = await sharp(await composeNativeGround(parts.filter(p => p !== part))).raw().toBuffer();
  const at = (110 * 320 + 95) * 4;
  assert.ok(exposed[at] > 230 && exposed[at + 1] > 230);
});

test('matching copies at two different locations are not assigned arbitrarily', async () => {
  await assert.rejects(readCompositionSheet(await source(true), await sheet(), [255,0,255]), /could not be verified/);
});

test('removes white paper from inset object cards and retains enclosed white logo ink', async () => {
  const size = 512, roles = [['', 'Base', '#808080'], ['Logos', 'Logo', '#ffff00']];
  const cells = [[0, 0], [256, 0], [0, 256]].map(([x, y], index) => {
    const paper = index ? '#ffffff' : '#f3ebdc';
    const mark = index ? '<rect x="66" y="75" width="100" height="64" fill="navy"/><rect x="92" y="92" width="25" height="22" fill="white"/>' : '';
    return '<g transform="translate(' + x + ' ' + y + ')"><rect x="6" y="5" width="244" height="10" fill="' +
      (index ? 'yellow' : '#808080') + '"/><rect x="6" y="16" width="244" height="234" fill="' + paper + '"/>' + mark + '</g>';
  });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="magenta"/>'+cells.join('')+'</svg>';
  const cards = await readInsetCards(await sharp(await png(svg)).ensureAlpha().raw().toBuffer(), size, [255,0,255], roles);
  assert.equal(cards.length, 3);
  for (const card of cards.slice(1)) {
    assert.equal(card.width, 100);
    assert.equal(card.height, 64);
    const k = (25 * card.width + 35) * 4;
    assert.deepEqual(Array.from(card.data.subarray(k,k+4)), [255,255,255,255]);
  }
});
