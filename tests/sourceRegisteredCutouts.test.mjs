import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { composeNativeGround } from '../src/lib/objectLayers/photoshop.mjs';
import { clusteredSheetRegions, packedSheetRegions, sheetRegions } from '../src/lib/objectLayers/sheetGutters.mjs';
import { sourceRegisteredCutouts } from '../src/lib/objectLayers/sourceRegisteredCutouts.mjs';
import { generateWhiteComposition, readBackgroundRemovedComposition, repairWhiteComposition } from '../src/lib/objectLayers/whiteComposition.mjs';

const svg = (w, h, art, ground = '') => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${ground ? `<rect width="100%" height="100%" fill="${ground}"/>` : ''}${art}</svg>`)).png().toBuffer();

test('sheet gutters follow transparent gaps when VELA drifts across the expected grid', () => {
  const width = 90, height = 90, data = Buffer.alloc(width * height * 4);
  for (const [left, right] of [[2, 25], [28, 48], [65, 84]]) for (let y = 4; y < 19; y++) {
    for (let x = left; x < right; x++) data[(y * width + x) * 4 + 3] = 255;
  }
  const regions = sheetRegions({ data, info: { width, height } }, 3);
  assert.equal(regions[1].left, 27);
  for (let x = 25; x < 45; x++) data[(10 * width + x) * 4 + 3] = 255;
  assert.equal(sheetRegions({ data, info: { width, height } }, 3), null);
});

test('uneven rows use true sheet gaps and do not divide artwork at a dropped mask', () => {
  const width = 200, height = 160, data = Buffer.alloc(width * height * 4);
  const opaque = Buffer.alloc(width * height * 4, 255);
  function mark(l, t, r, b, hasAlpha = true) {
    for (let y = t; y < b; y++) for (let x = l; x < r; x++) {
      const i = (y * width + x) * 4;
      opaque[i] = 0;
      if (hasAlpha) data[i + 3] = 255;
    }
  }
  mark(20, 15, 65, 51);
  mark(70, 15, 104, 51); // Tight gap between parts of one design.
  mark(120, 17, 156, 55);
  mark(102, 27, 124, 35, false); // The mask dropped a bridge of dark artwork.
  mark(34, 97, 81, 141);
  mark(117, 101, 171, 144);
  const regions = packedSheetRegions({ data, info: { width, height } }, opaque, 9);
  assert.equal(regions.length, 3);
  assert.equal(regions[0].width, 200);
  assert.equal(regions[1].top, regions[2].top);
  assert.ok(regions[2].left > 81 && regions[2].left < 117);
});

test('a tall cutout beside two short cutouts preserves all three objects', () => {
  const width = 200, height = 160;
  const data = Buffer.alloc(width * height * 4), opaque = Buffer.alloc(data.length, 255);
  for (const [l, t, r, b] of [[20, 15, 86, 143], [110, 19, 176, 74], [126, 82, 169, 138]]) {
    for (let y = t; y < b; y++) for (let x = l; x < r; x++) {
      const i = (y * width + x) * 4;
      data[i + 3] = 255;
      opaque[i] = 0;
    }
  }
  const regions = packedSheetRegions({ data, info: { width, height } }, opaque, 9);
  assert.equal(regions.length, 3);
  assert.equal(regions[0].height, height);
  assert.equal(regions[1].top + regions[1].height, regions[2].top);
});

test('disconnected accents stay with their object on a staggered sheet', async () => {
  const cutout = await svg(1248, 832, `<g fill="#651c37">
    <rect x="80" y="75" width="240" height="270"/>
    <rect x="328" y="110" width="45" height="180"/>
    <rect x="700" y="250" width="250" height="310"/>
    <rect x="958" y="320" width="37" height="180"/>
  </g>`);
  const alpha = await sharp(cutout).raw().toBuffer({ resolveWithObject: true });
  const opaque = await sharp(cutout).flatten({ background: '#fff' }).ensureAlpha().raw().toBuffer();
  const regions = await clusteredSheetRegions(alpha, opaque, 2);
  assert.equal(regions?.length, 2);
  assert.ok(regions[0].left < 340 && regions[0].left + regions[0].width > 340);
  assert.ok(regions[0].left + regions[0].width < regions[1].left);
  assert.ok(regions[1].left < 980 && regions[1].left + regions[1].width > 980);
});

test('interlocking cutout bounds require a new sheet instead of a second silhouette mask', async () => {
  const upper = '<path fill="#ffc426" d="M0 0H105L0 90Z"/>';
  const lower = '<path fill="#1194bb" d="M110 0V95H0Z"/>';
  const source = await svg(250, 240, upper + `<g transform="translate(140 145)">${lower}</g>`, '#651c37');
  const cutout = await svg(1536, 1024, `<g transform="translate(95 41) scale(8)">${upper}</g>
    <g transform="translate(240 160) scale(8)">${lower}</g>`);
  const sheet = await sharp(cutout).flatten({ background: '#fff' }).png().toBuffer();
  let removals = 0;
  await assert.rejects(readBackgroundRemovedComposition(source, sheet, {
    packedLayout: true, removeBackground: async () => { removals++; return cutout; },
  }), /changed the artwork layout or left out parts/);
  assert.equal(removals, 1);
});

test('tight white gutters keep the base, corner, patterned border and badge independently editable', async () => {
  const ground = '#661932';
  const corner = '<path fill="#ffbf29" d="M0 0h94L0 44z"/><path fill="#c95c2e" d="M0 0h65L0 16z"/>';
  const border = '<path fill="#2aa9bb" d="M0 0l122 56H0z"/><path fill="#173f67" d="M7 10l85 40H76L7 18z"/>';
  const badge = '<path fill="#df9934" d="M0 0h47v32L23 48 0 32z"/><circle cx="23" cy="19" r="8" fill="#fff"/>';
  const source = await svg(260, 260, corner + `<g transform="translate(0 204)">${border}</g>
    <g transform="translate(104 70)">${badge}</g>`, ground);
  const drawing = `<g transform="translate(414 26) scale(9)">${corner}</g>
    <g transform="translate(26 532) scale(16)">${border}</g>
    <g transform="translate(1510 27) scale(10)">${badge}</g>`;
  const cutout = await svg(2048, 2048, drawing);
  const sheet = await svg(2048, 2048, `<rect x="28" y="26" width="360" height="415" fill="${ground}"/>` + drawing, '#fff');
  // The remover can discard a uniform color sample while retaining the
  // contours and white ink of the actual artwork.
  const parts = await readBackgroundRemovedComposition(source, sheet, { packedLayout: true,
    removeBackground: async artwork => { assert.deepEqual(artwork, sheet); return cutout; } });
  assert.equal(parts.length, 4);
  assert.equal(parts[0].name, 'Base color');
  const decorations = parts.filter(part => part.group === 'Background Design');
  assert.equal(decorations.length, 2);
  assert.ok(decorations.every(part => part.left <= 3));
  const foreground = parts.find(part => part.group === 'Graphics');
  assert.ok(Math.abs(foreground.left - 104) <= 4);
  assert.ok(Math.abs(foreground.top - 70) <= 4);
  const [cornerLayer] = decorations;
  const pixels = await sharp(await composeNativeGround(parts.filter(part => part !== cornerLayer))).ensureAlpha().raw().toBuffer();
  assert.deepEqual([...pixels.subarray(0, 4)], [102, 25, 50, 255]);
  const whiteInk = (89 * 260 + 127) * 4;
  assert.deepEqual([...pixels.subarray(whiteInk, whiteInk + 4)], [255, 255, 255, 255]);
  const remainingBorder = (244 * 260 + 8) * 4;
  assert.deepEqual([...pixels.subarray(remainingBorder, remainingBorder + 4)], [42, 169, 187, 255]);
});

test('the compositor preserves the remover RGB, soft alpha, and opaque white ink', async () => {
  const art = '<rect width="70" height="70" fill="#f6a50e"/><rect y="70" width="70" height="8" fill="#f6a50e" opacity=".5"/><circle cx="35" cy="35" r="14" fill="#fff"/>';
  const source = await svg(180, 200, `<g transform="translate(50 52)">${art}</g>`);
  const clean = await svg(1024, 1024, `<g transform="translate(184 162) scale(8)">${art}</g>`);
  const sheet = await sharp(clean).flatten({ background: '#fff' }).png().toBuffer();
  const { data, info } = await sharp(clean).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3] || data[i + 3] === 255) continue;
    const alpha = data[i + 3] / 255;
    for (let c = 0; c < 3; c++) data[i + c] = Math.round(data[i + c] * alpha + 255 * (1 - alpha));
  }
  const cutout = await sharp(data, { raw: info }).png().toBuffer();
  const parts = await readBackgroundRemovedComposition(source, sheet, { packedLayout: true, savedCutout: () => cutout });
  const pixels = await sharp(await composeNativeGround(parts)).ensureAlpha().raw().toBuffer();
  const softEdge = (125 * 180 + 84) * 4;
  assert.ok(pixels[softEdge + 3] >= 125 && pixels[softEdge + 3] <= 131);
  assert.ok(pixels[softEdge + 2] >= 131 && pixels[softEdge + 2] <= 139, 'the submitted remover RGB survives placement');
  const whiteInk = (87 * 180 + 85) * 4;
  assert.deepEqual([...pixels.subarray(whiteInk, whiteInk + 4)], [255, 255, 255, 255]);
});

test('a compact retry aligns a full backdrop independently of how it is sized on the sheet', async () => {
  const backdrop = '<rect width="200" height="250" fill="#650a28"/><path fill="#ffc126" d="M0 126l126 124H0z M200 180v70h-72z"/>';
  const emblem = '<path fill="#ecf5ff" d="M80 50h42v28l-21 13-21-13z"/><circle cx="101" cy="68" r="9" fill="#193a83"/>';
  const [source, cutout] = await Promise.all([
    svg(200, 250, backdrop + emblem),
    svg(2048, 2048, `<g transform="translate(150 80) scale(2)">${backdrop}</g>
      <g transform="translate(1087 117) scale(3.5)">${emblem}</g>`),
  ]);
  const sheet = await sharp(cutout).flatten({ background: '#fff' }).png().toBuffer();
  const parts = await readBackgroundRemovedComposition(source, sheet, { grid: 2, savedCutout: () => cutout });
  assert.equal(parts.length, 3);
  assert.deepEqual([parts[1].left, parts[1].top, parts[1].width, parts[1].height], [0, 0, 200, 250]);
  assert.equal(parts[1].group, 'Background Design');
  assert.ok(Math.abs(parts[2].left - 80) <= 2 && Math.abs(parts[2].top - 50) <= 2);
  const sourceWithExtraArt = await svg(200, 250, backdrop + emblem +
    '<rect x="70" y="115" width="70" height="35" fill="#54cbdf"/>');
  await assert.rejects(readBackgroundRemovedComposition(sourceWithExtraArt, sheet, { grid: 2, savedCutout: () => cutout }),
    /changed the artwork layout or left out parts/);
});

test('a packed sheet keeps a vertical patterned backdrop and an editable foreground', async () => {
  const backdrop = '<rect width="160" height="250" fill="#ef9ab8"/>' +
    '<path fill="#146777" d="M0 0h18v250H0z M142 0h18v250h-18z M50 0h4v250h-4z M100 0h4v250h-4z"/>';
  const badge = '<path fill="#172839" d="M57 78h46v48H57z M68 89v26h24V89z" fill-rule="evenodd"/>';
  const source = await svg(160, 250, backdrop + badge);
  const cutout = await svg(1536, 1024, `<g transform="translate(48 40) scale(3.5)">${backdrop}</g>
    <g transform="translate(490 12) scale(6)">${badge}</g>`);
  const sheet = await sharp(cutout).flatten({ background: '#fff' }).png().toBuffer();
  const parts = await readBackgroundRemovedComposition(source, sheet, { packedLayout: true, savedCutout: () => cutout });
  assert.equal(parts.length, 3);
  assert.equal(parts[1].group, 'Background Design');
  assert.deepEqual([parts[1].left, parts[1].top, parts[1].width, parts[1].height], [0, 0, 160, 250]);
  assert.ok(Math.abs(parts[2].left - 57) <= 2 && Math.abs(parts[2].top - 78) <= 2);
  const raster = await sharp(await composeNativeGround(parts)).raw().toBuffer();
  assert.deepEqual([...raster.subarray((96 * 160 + 76) * 4, (96 * 160 + 76) * 4 + 4)], [239, 154, 184, 255]);
  const damagedMask = await svg(1536, 1024, `<g transform="translate(48 40) scale(3.5)">
    <rect width="18" height="250" fill="#146777"/><rect x="142" width="18" height="250" fill="#146777"/></g>
    <g transform="translate(490 12) scale(6)">${badge}<rect x="68" y="89" width="24" height="26" fill="#fff"/></g>`);
  await assert.rejects(readBackgroundRemovedComposition(source, sheet, {
    packedLayout: true, savedCutout: () => damagedMask, removeBackground: () => { throw Error('Use the saved mask'); },
  }), /changed the artwork layout or left out parts/);
});

test('a multicolor diagonal design retains its pale plate through removal and repairs a missing plate separately', async () => {
  const width = 160, height = 240, model = 'gpt-image-2.6-sunburst';
  const field = '<rect width="160" height="240" fill="#f5efe4"/>' +
    '<path fill="#183259" d="M0 52L160 204V240H0z"/>' +
    '<path fill="#f79e23" d="M0 0h44l116 120v84L0 52z"/>' +
    '<path fill="#44231f" d="M0 30l160 152v6L0 36z"/>';
  const badge = '<path fill="#197854" d="M0 0h35v14L18 26 0 14z"/>' +
    '<circle cx="18" cy="9" r="5" fill="#fff"/>';
  const mark = `<g transform="translate(104 26)">${badge}</g>`;
  const plateCard = `<g transform="translate(48 50) scale(3.7 3)">${field}</g>`;
  const markCard = `<g transform="translate(680 140) scale(7)">${badge}</g>`;
  const source = await svg(width, height, field + mark);
  const [goodMask, damagedMask, markMask, plateMask, duplicateMask, redrawnMask] = await Promise.all([
    svg(1536, 1024, plateCard + markCard),
    svg(1536, 1024, plateCard.replace('fill="#f5efe4"', 'fill="none"') + markCard),
    svg(1536, 1024, markCard),
    svg(2048, 2048, `<g transform="translate(0 110) scale(7)">${field}</g>`),
    svg(2048, 2048, `<g transform="translate(410 110) scale(7)">${field + mark}</g>`),
    svg(2048, 2048, `<g transform="translate(410 110) scale(7)">${field.replace('#183259', '#602234')}</g>`),
  ]);
  const paper = image => sharp(image).flatten({ background: '#fff' }).png().toBuffer();
  const sheet = await paper(goodMask);
  const result = await generateWhiteComposition(source, {
    model, edit: async ({ prompt, inputs }) => {
      assert.match(prompt, /Several colors or patterns reach the source edges/);
      assert.deepEqual(inputs[0].image, source);
      return { buffer: sheet };
    },
    removeBackground: async () => damagedMask,
  });
  assert.deepEqual(result.map(part => part.name), ['Canvas', 'Background artwork', 'Layer 2']);
  const verifyPlate = async parts => {
    const plate = await sharp(parts[1].image).raw().toBuffer();
    const at = (x, y) => [...plate.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];
    assert.deepEqual(at(122, 35), [245, 239, 228, 255], 'moving the mark reveals the clean pale field');
    assert.deepEqual(at(12, 210), [24, 50, 89, 255]);
    assert.ok(Math.abs(parts[2].left - 104) <= 2);
    assert.ok(Math.abs(parts[2].top - 26) <= 2);
    const { data, info } = await sharp(parts[2].image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const ink = (x, y) => [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)];
    assert.deepEqual(ink(Math.round(info.width / 2), 9), [255, 255, 255, 255], 'the badge retains its white printed detail');
    assert.equal(ink(2, info.height - 4)[3], 0, 'neutral sheet matter below the badge stays transparent');
  };
  await verifyPlate(result);
  let draft;
  await assert.rejects(readBackgroundRemovedComposition(source, await paper(markMask), {
    packedLayout: true, savedCutout: () => markMask, saveRepairDraft: value => { draft = value; },
  }), /changed the artwork layout/);
  assert.equal(draft.foreground.length, 1);
  const regenerate = async mask => {
    const repairSheet = await paper(mask);
    return repairWhiteComposition(source, draft, {
      model, edit: async ({ prompt, settings }) => {
        assert.match(prompt, /ONE clean, rectangular background plate/);
        assert.match(prompt, /Remove only the complete foreground graphics in these source regions/);
        const [w, h] = settings.size.split('x').map(Number);
        assert.ok(Math.abs(w / h - width / height) < .01);
        return { buffer: repairSheet };
      },
      removeBackground: async input => {
        assert.deepEqual(input, repairSheet);
        return mask;
      },
    });
  };
  await verifyPlate(await regenerate(plateMask));
  await assert.rejects(regenerate(duplicateMask), /changed the artwork layout/);
  const grouped = await regenerate(redrawnMask);
  assert.equal(grouped[1].name, 'Background artwork (grouped)');
  await verifyPlate(grouped);
  const [verified] = draft.foreground;
  draft.foreground.push({ ...verified, id: verified.id + 1, top: 140 });
  const partial = await regenerate(redrawnMask);
  assert.equal(partial.length, 3, 'a mismatched candidate stays grouped rather than invalidating the good layer');
  await verifyPlate(partial);
});

for (const [ground, accent, mark, baseCard] of [
  ['#581027', '#f3ad14', '#c1dded', true],
  ['#113d42', '#ed6947', '#e9e18b', true],
  ['#fff', '#9e143e', '#206d88', false],
]) test(`source registration keeps the VELA cutouts and a clean ${ground} base when the sheet rearranges its objects`, async () => {
  const first = `<path fill="${accent}" d="M0 13L25 0l29 10-5 26-20 7-22-8z M16 13l5 14 19 4 4-15-17-8z" fill-rule="evenodd"/>`;
  const second = `<path fill="${mark}" d="M15 0h38v15h15v29H51v18H20V48H0V18h15z"/>`;
  const sourceArt = `<g transform="translate(34 51)">${first}</g><g transform="translate(140 188)">${second}</g>
    <rect x="208" y="89" width="4" height="4" fill="#221147"/>`;
  const [source, firstCutout, secondCutout, groundCutout] = await Promise.all([
    svg(260, 320, sourceArt, ground),
    svg(432, 344, `<g transform="scale(8)">${first}</g>`),
    svg(476, 434, `<g transform="scale(7)">${second}</g>`),
    baseCard ? svg(520, 590, '', ground) : null,
  ]);
  const cutouts = [groundCutout, firstCutout, secondCutout].filter(Boolean);
  const cards = await Promise.all(cutouts.map(async cutout => {
    const { data, info } = await sharp(cutout).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { ...info, data };
  }));
  const parts = await sourceRegisteredCutouts(source, cards);
  assert.equal(parts.length, 3);
  if (baseCard) {
    const reordered = await sourceRegisteredCutouts(source, [...cards.slice(1), cards[0]]);
    assert.equal(reordered?.length, 3);
    assert.ok(Math.abs(reordered[1].left - 34) <= 4);
    assert.equal(await sourceRegisteredCutouts(source, [cards[0], ...cards]), null);
  }
  assert.ok(parts.slice(1).every(part => part.pixelSource === 'vela-sheet'));
  assert.ok(Math.abs(parts[1].left - 34) <= 4);
  assert.ok(Math.abs(parts[2].top - 188) <= 4);
  const background = await sharp(parts[0].image).ensureAlpha().raw().toBuffer();
  const color = ground.length === 4 ? 'ffffff' : ground.slice(1);
  const base = Buffer.from(color + 'ff', 'hex');
  assert.ok(background.every((value, i) => Math.abs(value - base[i % 4]) <= 1));
  const composed = await sharp(await composeNativeGround(parts)).ensureAlpha().raw().toBuffer();
  const withoutFirst = await sharp(await composeNativeGround([parts[0], parts[2]])).ensureAlpha().raw().toBuffer();
  assert.notDeepEqual(withoutFirst, composed);
  const secondPixel = (210 * 260 + 170) * 4;
  assert.deepEqual(withoutFirst.subarray(secondPixel, secondPixel + 4), composed.subarray(secondPixel, secondPixel + 4));
  const removedSpeck = (90 * 260 + 210) * 4;
  assert.deepEqual(withoutFirst.subarray(removedSpeck, removedSpeck + 4), background.subarray(removedSpeck, removedSpeck + 4));
});

test('a shifted VELA sheet reconstructs transparent artwork with white details and editable objects', async () => {
  const first = '<path fill="#fff" d="M1 12L21 0l29 11-5 27-19 6-22-8z M15 13l5 15 18 4 4-15-16-8z" fill-rule="evenodd"/>';
  const second = '<path fill="#208995" opacity=".86" d="M15 0h38v15h15v29H51v18H20V48H0V18h15z"/>';
  const third = '<path fill="#b6264b" d="M0 35L33 0l31 33-16 15-16-12-14 15z"/>';
  const source = await svg(260, 285, `<g transform="translate(22 35)">${first}</g>
    <g transform="translate(154 178)">${second}</g><g transform="translate(119 62)">${third}</g>`);
  const art = `<g transform="translate(900 300) scale(8)">${first}</g>
    <g transform="translate(1410 270) scale(8)">${second}</g>
    <g transform="translate(430 1240) scale(10)">${third}</g>`;
  const cutout = await svg(2048, 2048, art);
  const sheet = await sharp(cutout).flatten({ background: '#fff' }).png().toBuffer();
  let calls = 0;
  const parts = await readBackgroundRemovedComposition(source, sheet, {
    removeBackground: async image => {
      assert.deepEqual(image, sheet);
      calls++;
      return cutout;
    },
  });
  assert.equal(calls, 1);
  assert.equal(parts.length, 4);
  const composed = await sharp(await composeNativeGround(parts)).ensureAlpha().raw().toBuffer();
  const whitePixel = (42 * 260 + 42) * 4;
  const translucentPixel = (198 * 260 + 180) * 4 + 3;
  assert.deepEqual([...composed.subarray(whitePixel, whitePixel + 4)], [255, 255, 255, 255]);
  assert.ok(composed[translucentPixel] >= 216 && composed[translucentPixel] <= 221);
  assert.equal(composed[3], 0);
  const whiteObject = parts.find(part => part.id && Math.abs(part.left - 23) <= 2);
  assert.ok(whiteObject);
  const hidden = await sharp(await composeNativeGround(parts.filter(part => part !== whiteObject))).ensureAlpha().raw().toBuffer();
  assert.equal(hidden[whitePixel + 3], 0);
  assert.equal(hidden[translucentPixel], composed[translucentPixel]);
});

test('a movable foreground keeps its same-color ink where it crosses an edge panel', async () => {
  const ground = '#600626', gold = '#ffb70e';
  const panel = `<path fill="${gold}" d="M0 0L208 126H0Z"/>
    <path fill="#102739" d="M0 28l160 98h-12L0 36zm0 33l105 65H93L0 69z"/>`;
  const graphic = `<path fill="${gold}" d="M20 0h25l-3 28 30 59-18 11-27-44L15 80 0 73l11-40z"/>`;
  const [source, board, subject] = await Promise.all([
    svg(258, 275, `<g transform="translate(0 149)">${panel}</g><g transform="translate(75 102)">${graphic}</g>`, ground),
    svg(208, 126, panel),
    svg(72, 98, graphic),
  ]);
  const cards = await Promise.all([board, subject].map(async image => {
    const { data, info } = await sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { ...info, data };
  }));
  const parts = await sourceRegisteredCutouts(source, cards);
  assert.equal(parts.length, 3);
  const foreground = parts.find(part => part.group === 'Graphics');
  assert.ok(foreground);
  const { data, info } = await sharp(foreground.image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const alpha = (x, y) => data[((y - foreground.top) * info.width + x - foreground.left) * 4 + 3];
  assert.ok(alpha(105, 122) >= 240, 'upper silhouette is independently editable');
  assert.ok(alpha(84, 166) >= 240, 'the lower tip remains part of the same silhouette where it reaches the panel');
});
