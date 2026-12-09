import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { readTransparentComposition } from '../src/lib/objectLayers/transparentComposition.mjs';

const png = (width, body) => sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + width + '">' + body + '</svg>')).png().toBuffer();
const base = '<rect width="896" height="896" fill="#122235"/>';
const mark = '<path fill="white" d="M100 200h18v18h-18zM500 700h18v18h-18z"/><circle cx="260" cy="360" r="8" fill="#fec847" opacity=".5"/>';
const source = await png(896, base + mark);
const grid = '<rect width="1024" height="32" fill="#808080"/><rect x="1024" width="1024" height="32" fill="#ff0080"/><g transform="translate(64 64)">' + base + '</g>';
test('one native VELA card keeps disconnected opaque and translucent artwork in one layer', async () => {
  const result = await readTransparentComposition(source, await png(2048, grid + '<g transform="translate(1088 64)">' + mark + '</g>'));
  assert.equal(result.length, 2);
  const part = result[1];
  assert.equal(part.pixelSource, 'vela-sheet');
  assert.deepEqual([part.left,part.top,part.width,part.height],[100,200,418,518]);
  const {data,info} = await sharp(part.image).raw().toBuffer({resolveWithObject:true});
  const at = (x,y) => data[(y*info.width+x)*4+3];
  assert.equal(at(5,5),255);
  assert.equal(at(160,160),128);
  assert.equal(at(75,70),0);
});
test('opaque saved sheets cannot fall back to locally inferred cutouts', async () => {
  const sheet = await png(2048, '<rect width="100%" height="100%" fill="magenta"/>' + grid);
  await assert.rejects(readTransparentComposition(source,sheet), /opaque sheet/);
});

test('a fragmented sheet is rejected instead of being published as editable layers', async () => {
  const cards = Array.from({ length: 10 }, (_, index) => {
    const x = index % 4 * 512;
    const y = Math.floor(index / 4) * 512;
    const color = index === 0 ? '#808080' : '#ff8000';
    return `<rect x="${x}" y="${y}" width="512" height="16" fill="${color}"/>
      <rect x="${x + 40}" y="${y + 40}" width="300" height="400" fill="#203040"/>`;
  }).join('');
  const sheet = await png(2048, cards);
  await assert.rejects(readTransparentComposition(source, sheet), /split the artwork into too many pieces/);
});

test('packed VELA cards keep their pixels, excluding labels and sheet dividers', async () => {
  const body = '<rect x="24" y="20" width="970" height="24" fill="#808080"/>' +
    '<rect x="24" y="44" width="970" height="920" fill="#eee"/>' +
    '<rect x="1048" y="20" width="970" height="24" fill="#ff0080"/>' +
    '<g transform="translate(1048 44)">' + mark + '<path d="M50 790h320v2H50z" fill="white"/></g>' +
    '<path fill="white" d="M380 25h240v15H380zM1404 25h240v15h-240z"/>';
  const sheet = await png(2048, body);
  const dividedSheet = await png(2048, body + '<rect y="1024" width="2048" height="2" fill="#fff" opacity=".45"/>');
  const hd = await png(2048, '');
  const [canvas, baseCard, slogan] = await readTransparentComposition(hd, dividedSheet);
  assert.equal(canvas.sheetArrangement, true);
  assert.equal(canvas.originalLayout, undefined);
  assert.equal(baseCard.name, 'Base color');
  assert.equal(slogan.name, 'Text');
  const expected = await sharp(sheet).extract({ left: 1048, top: 44, width: slogan.width, height: slogan.height }).raw().toBuffer();
  assert.deepEqual(await sharp(slogan.image).raw().toBuffer(), expected);
});
