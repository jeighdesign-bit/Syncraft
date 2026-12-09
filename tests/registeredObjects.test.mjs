import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { generateComposition } from '../src/lib/objectLayers/registeredObjects.mjs';
import { composeNativeGround } from '../src/lib/objectLayers/photoshop.mjs';
import { readCompositionSheet } from '../src/lib/objectLayers/registeredObjects.mjs';

const motif = '<path d="M0 0h22v6H7v24H0z" fill="#ec9133"/>';
const crest = '<path fill="white" fill-rule="evenodd" d="M0 0h28v28H0z M7 7v14h14V7z"/>';
const at = (x, y, drawing) => '<g transform="translate(' + x + ' ' + y + ')">' + drawing + '</g>';
const ground = '<rect width="224" height="224" fill="#193744"/>';
const drawings = [ground, at(12, 110, motif), at(168, 76, motif), at(84, 40, crest)];
const encode = (size, content) => sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="' + size +
  '" height="' + size + '">' + content + '</svg>')).png().toBuffer();
const source = await encode(224, drawings.join(''));

test('inset cards on paper and transparent gutters register from the provider sheet and keep the print at its source placement', async () => {
  const color='#fac128', navy='#06185a';
  const emblem='<path d="M0 0h65v12H18v36h32v12H0z" fill="'+color+'"/>';
  const base='<rect width="224" height="224" fill="'+navy+'"/>';
  const flat=await encode(224,base+at(78,88,emblem));
  const card=(x,strip,content)=>at(x,28,'<rect width="600" height="600" fill="white"/><rect width="600" height="32" fill="'+strip+'"/>'+content);
  const provider=await encode(2048,card(24,'#ff8000','<rect y="40" width="600" height="560" fill="'+navy+'"/>')+
    card(675,'#0080ff','<g transform="translate(125 146) scale(5)">'+emblem+'</g>'));
  const [background,object]=await readCompositionSheet(flat,provider);
  assert.equal(object.group,'Graphics');
  const rendered=await sharp(await composeNativeGround([background,object])).ensureAlpha().raw().toBuffer();
  const native=await sharp(flat).ensureAlpha().raw().toBuffer();
  assert.ok(rendered.reduce((sum,v,i)=>sum+Math.abs(v-native[i]),0)/native.length<1);
  const hidden=await sharp(background.image).ensureAlpha().raw().toBuffer();
  const removed=(100*224+82)*4;
  assert.deepEqual([...hidden.subarray(removed,removed+3)],[6,24,90]);
  await assert.rejects(readCompositionSheet(await encode(224,base),provider), /could not be verified/);
});

function editWith(cells, reference = source, baseTag = 'white') {
  return async ({ inputs, settings, prompt, model }) => {
    assert.equal(inputs.length, 1);
    assert.deepEqual(inputs[0].image, reference);
    assert.equal(settings.n, 1);
    assert.equal(model, 'gpt-image-2.6-sunburst');
    assert.match(prompt, /each distinct background graphic its own orange-tagged cell/i);
    const key = prompt.match(/Use solid (#[a-f0-9]{6})/)[1];
    const tags = [baseTag, '#ff8000', '#ff8000', '#ffff00'];
    const content = cells.map((cell, i) => at(i % 2 * 1024, (i >> 1) * 1024,
      '<rect width="1024" height="32" fill="' + tags[i] + '"/><g transform="translate(64 64) scale(4)">' + cell + '</g>')).join('');
    return { buffer: await encode(2048, '<rect width="100%" height="100%" fill="' + key + '"/>' + content) };
  };
}

test('adjacent edge-to-edge background objects keep their printed details and lift independently from a solid base', async () => {
  const upper = '<rect width="224" height="18" fill="#eaaa35"/><rect width="224" y="5" height="3" fill="white"/>' +
    '<rect x="7" y="12" width="3" height="3" fill="#193744"/>';
  const lower = '<rect y="19" width="224" height="12" fill="#3287aa"/><rect y="27" width="224" height="2" fill="#dba730"/>';
  const cells = [ground, upper, lower, drawings[3]];
  const original = await encode(224, cells.join(''));
  const parts = await generateComposition(original, { model: 'gpt-image-2.6-sunburst', edit: editWith(cells, original, '#808080') });
  const [base, border, trim, logo] = parts;
  assert.deepEqual(parts.map(p => p.group), ['', 'Background Design', 'Background Design', 'Logos']);
  assert.equal(base.name, 'Base color');
  assert.deepEqual([border.left, border.top, border.width, trim.left, trim.top, trim.width], [0, 0, 224, 0, 19, 224]);
  const pixels = await sharp(border.image).raw().toBuffer();
  const dot = (13 * border.width + 8) * 4;
  assert.deepEqual([...pixels.subarray(dot, dot + 4)], [25,55,68,255]);
  const assembled = await sharp(await composeNativeGround(parts)).raw().toBuffer();
  for (const [hidden, visible] of [[border, [base,trim,logo]], [trim, [base,border,logo]]]) {
    const actual = await sharp(await composeNativeGround(visible)).raw().toBuffer();
    const start = hidden.top * 224 * 4, end = (hidden.top + hidden.height) * 224 * 4;
    assert.ok(actual.subarray(0,start).equals(assembled.subarray(0,start)));
    assert.ok(actual.subarray(end).equals(assembled.subarray(end)));
    assert.ok(actual.subarray(start,end).equals(Buffer.alloc(end - start, Buffer.from([25,55,68,255]))));
  }
  const reference = await sharp(original).raw().toBuffer();
  assert.ok(assembled.reduce((total, value, i) => total + Math.abs(value - reference[i]), 0) / reference.length < 1);
});

test('a decorated base in the new provider format cannot become a successful flattened background', async () => {
  const invalid = [ground + drawings[1], ...drawings.slice(1)];
  await assert.rejects(generateComposition(source, { model: 'gpt-image-2.6-sunburst',
    edit: editWith(invalid, source, '#808080') }), /printed artwork on the base/);
});

test('a missing narrow border is detected even when most of the image matches', async () => {
  const extra = '<rect y="220" width="224" height="3" fill="#f4ba60"/>';
  const flat = await encode(224, drawings.join('') + extra);
  await assert.rejects(generateComposition(flat, { model: 'gpt-image-2.6-sunburst',
    edit: editWith(drawings, flat, '#808080') }), /omitted a visible part/);
});

test('packed background card touching both canvas edges registers as a complete multi-color border', async () => {
  const navy = '<rect width="224" height="224" fill="#06185a"/>';
  const bands = '<rect width="224" height="24" fill="#edb736"/><rect y="7" width="224" height="6" fill="#f4f4ec"/>';
  const original = await encode(224, navy + bands);
  const card = (x, tag, fill, content) => at(x, 24, '<rect width="600" height="600" fill="' + fill +
    '"/><rect width="600" height="32" fill="' + tag + '"/>' + content);
  const sheet = await encode(2048, card(24,'#808080','#06185a','') +
    card(700,'#ff8000','#ff00ff','<g transform="translate(76 240) scale(2)">' + bands + '</g>'));
  const [base, border] = await readCompositionSheet(original, sheet);
  assert.equal(base.name, 'Base color');
  assert.equal(border.group, 'Background Design');
  assert.deepEqual([border.left,border.top,border.width], [0,0,224]);
  const hidden = await sharp(base.image).raw().toBuffer();
  assert.ok(hidden.equals(await sharp(await encode(224, navy)).raw().toBuffer()), 'the base must be solid');
  const restored = await sharp(await composeNativeGround([base, border])).raw().toBuffer();
  const reference = await sharp(original).raw().toBuffer();
  assert.ok(restored.every((value, i) => Math.abs(value - reference[i]) <= 4));
});

test('a saved sheet containing only a decorated background yields upper and lower panels without fragmenting the stripes', async () => {
  const stripes = '<rect width="224" height="16" fill="#dba730"/><rect y="18" width="224" height="4" fill="white"/>';
  const artwork = ground + stripes + at(0, 202, stripes);
  const original = await encode(224, artwork);
  const card = at(24, 24, '<rect width="480" height="510" fill="#193744"/><rect width="480" height="28" fill="#ff8000"/>' +
    '<g transform="translate(15 40) scale(2)">' + artwork + '</g>');
  const [base,upper,lower,...extra] = await readCompositionSheet(original, await encode(2048, card));
  assert.deepEqual([base.name,upper.name,lower.name,extra.length], ['Base color','Upper border','Lower border',0]);
  assert.equal(upper.group, 'Background Design');
  assert.equal(lower.group, 'Background Design');
  assert.ok((await sharp(base.image).raw().toBuffer()).equals(await sharp(await encode(224, ground)).raw().toBuffer()));
  assert.ok((await sharp(await composeNativeGround([base,upper,lower])).raw().toBuffer()).equals(await sharp(original).raw().toBuffer()));
});

test('repeated shapes, genuine white ink and holes retain independent native placements', async () => {
  const [base, first, second, logo] = await generateComposition(source, { edit: editWith(drawings), model: 'gpt-image-2.6-sunburst' });
  assert.equal(base.originalLayout, true);
  assert.ok(!base.sourceRecovered);
  assert.deepEqual([first.group, second.group, logo.group], ['Background Design', 'Background Design', 'Logos']);
  assert.deepEqual([first.left, first.top, second.left, second.top, logo.left, logo.top], [12,110,168,76,84,40]);
  const sample = await sharp(logo.image).raw().toBuffer();
  assert.deepEqual([...sample.subarray(0,4)], [255,255,255,255]);
  assert.equal(sample[(14 * logo.width + 14) * 4 + 3], 0);
  const hidden = await sharp(await composeNativeGround([base, second, logo])).ensureAlpha().raw().toBuffer();
  const expected = await sharp(await encode(224, [ground, ...drawings.slice(2)].join(''))).ensureAlpha().raw().toBuffer();
  for (let y = first.top; y < first.top + first.height; y++) {
    const at = (y * 224 + first.left) * 4;
    assert.deepEqual(hidden.subarray(at, at + first.width * 4), expected.subarray(at, at + first.width * 4));
  }
});

test('fabric accidentally copied around a logo and through its counter stays on the ground when moved', async () => {
  const fabric = at(80, 36, '<rect width="36" height="36" fill="#274d61"/>' +
    Array.from({ length: 9 }, (_, i) => '<rect x="' + i * 4 + '" width="2" height="36" fill="#907685"/>').join(''));
  const engraving = at(87, 42, '<rect width="4" height="4" fill="#885522"/>');
  const cells = [ground + fabric, drawings[1], drawings[2], drawings[3] + engraving];
  const reference = await encode(224, cells.join(''));
  const [base, ...parts] = await generateComposition(reference, {
    edit: editWith([cells[0], cells[1], cells[2], fabric + cells[3]], reference),
    model: 'gpt-image-2.6-sunburst',
  });
  assert.ok(!base.sourceRecovered);
  const logo = parts.find(p => p.group === 'Logos');
  assert.deepEqual([logo.left, logo.top, logo.width, logo.height], [84,40,28,28]);
  const pixels = await sharp(logo.image).ensureAlpha().raw().toBuffer();
  for (let y = 8; y < 20; y++) for (let x = 8; x < 20; x++) assert.equal(pixels[(y * 28 + x) * 4 + 3], 0);
  assert.deepEqual([...pixels.subarray(0,4)], [255,255,255,255]);
  const engraved = (3 * logo.width + 4) * 4;
  assert.deepEqual([...pixels.subarray(engraved, engraved + 4)], [136,85,34,255]);
  const hidden = await sharp(await composeNativeGround([base, ...parts.filter(p => p !== logo)])).ensureAlpha().raw().toBuffer();
  const expected = await sharp(await encode(224, cells.slice(0,3).join(''))).ensureAlpha().raw().toBuffer();
  for (let y = 36; y < 72; y++) for (let x = 80; x < 116; x++) {
    const offset = (y * 224 + x) * 4;
    // All exposed fabric now comes from the resampled generated background.
    assert.ok(Math.abs(hidden[offset] - expected[offset]) <= 24);
  }
  const rendered = await sharp(await composeNativeGround([base,...parts])).raw().toBuffer();
  const original = await sharp(reference).ensureAlpha().raw().toBuffer();
  const error = rendered.reduce((sum, value, i) => sum + Math.abs(value - original[i]), 0) / rendered.length;
  assert.ok(error < 1);
});

for (const [problem, cell] of [['duplicate', drawings[1]], ['shifted', at(78, 120, motif)]]) {
  test('rejects a ' + problem + ' slot without producing substitute layers', async () => {
    await assert.rejects(generateComposition(source, { edit: editWith([ground, drawings[1], cell, drawings[3]]),
      model: 'gpt-image-2.6-sunburst' }), /could not be verified/);
  });
}

test('overlapping objects retain their generated colors and the lower object stays complete behind the upper one', async () => {
  const bar = color => at(72, 52, '<rect width="48" height="16" fill="' + color + '"/>');
  const front = at(88, 44, '<rect width="15" height="36" fill="white"/>');
  const flat = await encode(224, [ground, drawings[1], bar('#e89231'), front].join(''));
  const [base, motifLayer, lower, upper] = await generateComposition(flat, {
    model: 'gpt-image-2.6-sunburst', edit: editWith([ground, drawings[1], bar('#e79538'), front], flat),
  });
  const hidden = await sharp(await composeNativeGround([base,motifLayer,lower])).ensureAlpha().raw().toBuffer();
  const composed = await sharp(await composeNativeGround([base,motifLayer,lower,upper])).ensureAlpha().raw().toBuffer();
  const k = (60 * 224 + 95) * 4;
  assert.deepEqual([...hidden.subarray(k,k+4)], [231,149,56,255]);
  assert.deepEqual([...composed.subarray(k,k+4)], [255,255,255,255]);
});
