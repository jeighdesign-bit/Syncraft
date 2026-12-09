import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { generateObjectFrame } from '../src/lib/objectLayers/objectFrame.mjs';
import { initialReview } from '../src/lib/objectLayers/review.mjs';

const inventory = { items: [
  { name: 'Crest', group: 'Logos', box: [80, 60, 240, 220] },
  { name: 'Branch', group: 'Background Design', box: [750, 400, 940, 900] },
] };
const source = await sharp({ create: { width: 240, height: 400, channels: 3, background: '#f3efe9' } }).png().toBuffer();

function generate(branch, removeBackground) {
  let calls = 0;
  const render = background => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="2048" height="2048">${background}<circle cx="512" cy="1024" r="200" fill="white"/>${branch}</svg>`)).png().toBuffer();
  removeBackground ??= () => render('');
  const result = generateObjectFrame(source, { inventory, model: 'gpt-image-2.6-sunburst', removeBackground, edit: async ({ settings, prompt }) => {
    assert.equal(++calls, 1);
    assert.equal(settings.n, 1);
    assert.match(prompt, /pure white for the entire temporary background/);
    return { buffer: await render('<rect width="100%" height="100%" fill="white"/>') };
  } });
  return result;
}

test('two objects from a single image edit become separate, nonoverlapping layers', async () => {
  const [base, crest, branch] = await generate('<rect x="1410" y="720" width="220" height="610" fill="#a5792d"/>');
  assert.equal(base.name, 'White background');
  assert.equal(crest.name, 'Crest');
  assert.equal(branch.name, 'Branch');
  assert.ok(crest.left + crest.width < branch.left);
  const { data, info } = await sharp(crest.image).raw().toBuffer({ resolveWithObject: true });
  const middle = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * 4;
  assert.equal(data[3], 0);
  assert.deepEqual([...data.subarray(middle, middle + 4)], [255, 255, 255, 255]);
});

test('missing and overlapping objects cannot silently become finished layers', async () => {
  await assert.rejects(generate(''), /object is missing/);
  await assert.rejects(generate('<rect x="900" y="1024" width="350" height="60" fill="black"/>'), /crossed the space/);
});

test('object framing places the Background Remover RGB and alpha as returned', async () => {
  let removals = 0;
  const parts = await generate('<rect x="1410" y="720" width="220" height="610" fill="#a5792d"/>', async sheet => {
    removals++;
    assert.equal((await sharp(sheet).metadata()).width, 2048);
    const mask = '<svg xmlns="http://www.w3.org/2000/svg" width="2048" height="2048"><path d="M200 720h600v600H200z M492 1004v40h40v-40z" fill-rule="evenodd" fill="blue"/><rect x="1410" y="720" width="220" height="610" fill="#a5792d"/></svg>';
    return sharp(Buffer.from(mask)).png().toBuffer();
  });
  assert.equal(removals, 1);
  assert.equal(initialReview(parts)[0].hidden, true);
  const [crest, branch] = await Promise.all(parts.slice(1).map(p => sharp(p.image).raw().toBuffer()));
  function sample(pixels, part, x, y) {
    const offset = 4 * (Math.floor(part.height * y) * part.width + Math.floor(part.width * x));
    return [...pixels.subarray(offset, offset + 4)];
  }
  assert.equal(sample(crest, parts[1], .5, .5)[3], 0);
  assert.deepEqual(sample(crest, parts[1], .5, .3), [0,0,255,255]);
  assert.deepEqual(sample(branch, parts[2], .5, .5), [165,121,45,255]);
});

test('a Background Remover error cannot trigger local masking', async () => {
  await assert.rejects(generate('', async () => { throw new Error('offline'); }), /Background Remover could not process/);
});
