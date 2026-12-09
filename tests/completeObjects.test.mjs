import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { completeObjects } from '../src/lib/objectLayers/completeObjects.mjs';
import { composeNativeGround } from '../src/lib/objectLayers/photoshop.mjs';

async function part(id, group, name, left, top, width, height, drawing) {
  const image = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${drawing}</svg>`)).png().toBuffer();
  return { id, group, name, left, top, width, height, image };
}
const rect = color => '<rect width="100%" height="100%" fill="' + color + '"/>';
const pixels = async parts => sharp(await composeNativeGround(parts)).ensureAlpha().raw().toBuffer();

test('a crest carries its internal lettering when moved, while a seal and standalone text block move independently', async () => {
  const base = await part(0, '', 'Base', 0, 0, 160, 120, rect('#afcb54'));
  const outline = await part(1, 'Logos', 'Crest', 10, 10, 58, 58, '<circle cx="29" cy="29" r="26" fill="none" stroke="navy" stroke-width="5"/>');
  const inside = await part(2, 'Text', 'Inscription', 30, 36, 19, 7, rect('white'));
  const seal = await part(3, 'Logos', 'Seal', 75, 15, 26, 26, '<circle cx="13" cy="13" r="13" fill="gold"/>');
  const letters = await Promise.all([12,20,28].map((x,i) => part(i+4,'Text','Letter '+i,x,85,6,12,rect('black'))));
  const old = [base, outline, inside, seal, ...letters];
  const next = await completeObjects(old);
  assert.deepEqual(next.map(p => p.id), [0,1,3,4]);
  assert.deepEqual(await pixels(next), await pixels(old));
  const moved = p => ({ ...p, left: p.left + 21, top: p.top + 8 });
  assert.deepEqual(await pixels(next.map(p => p.id === 1 ? moved(p) : p)),
    await pixels(old.map(p => [1,2].includes(p.id) ? moved(p) : p)));
  assert.deepEqual(await pixels(next.filter(p => p.id !== 4)), await pixels([base,outline,inside,seal]));
});

test('the complete printed field is a movable pixel layer and detached background ornaments stay independent', async () => {
  const base = await part(0,'','Base',0,0,160,120,rect('#2f4a31') + '<path d="M0 0L160 98v22L0 22z" fill="#a0c520"/>');
  const ornaments = await Promise.all([20,110].map((x,i) => part(i+1,'Background Design','Star '+i,x,30,12,12,rect('gold'))));
  const layers = await completeObjects([base,...ornaments]);
  assert.deepEqual(layers.map(p=>p.name), ['Canvas','Background artwork','Star 0','Star 1']);
  assert.deepEqual(await pixels(layers.slice(0,2)), await pixels([base]));
  assert.ok((await pixels(layers.slice(0,1))).every(n=>n===0));
});
