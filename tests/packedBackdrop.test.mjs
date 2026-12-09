import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { cleanPackedBackdrop } from '../src/lib/objectLayers/packedBackdrop.mjs';
import { openJobStore } from '../src/lib/objectLayers/store.mjs';
import { needsBackgroundObjectUpgrade } from '../src/lib/objectLayers/review.mjs';

const width = 200, height = 160;
function field(tone) {
  const data = Buffer.alloc(width * height * 4);
  for (let p = 0; p < width * height; p++) {
    const x = p % width, y = Math.floor(p / width);
    const stripe = x >= 115 && x <= 118;
    const shade = 1 - .07 * x / width - (stripe ? .2 : 0);
    data.set([...tone.map(v => Math.round(v * shade)), x < 4 && y < 40 ? 0 : 255], p * 4);
  }
  return { data, width, height };
}
const pixel = (data, x, y) => [...data.subarray(4 * (y * width + x), 4 * (y * width + x) + 4)];

test('splitting an old combined background preserves foreground edits and checks the current review revision', async () => {
  const store = openJobStore(':memory:');
  try {
    const image = await sharp({ create: { width: 12, height: 12, channels: 4, background: '#102030' } }).png().toBuffer();
    const project = 'test', job = store.prepare(project, 'design', image, 12, 12, Date.now()+60000, 'vela');
    const token = store.claim(project, job.id);
    store.beginGeneration(project, job.id, token, { layout: 'original' });
    store.finishGeneration(job.id, token, { status: 'image_received' }, image);
    const base = { id: 0, name: 'Canvas', group: '', left: 0, top: 0, width: 12, height: 12, image, originalLayout: true };
    const carrier = { ...base, id: 4, name: 'Background artwork', group: 'Background Design' };
    const logo = { ...base, id: 1, name: 'Logo', group: 'Logos' };
    const ready = await store.finishObjectFrame(project, job.id, token, [base,carrier,logo]);
    assert.ok(needsBackgroundObjectUpgrade(ready));
    const moved = store.save(project, job.id, ready.revision, ready.review.map((r,i) => i === 1 ? { ...r, x: 17 } : r));
    const split = { image, parts: [{ ...carrier, id: 5, name: 'Upper border' }, { ...carrier, id: 6, name: 'Lower border' }] };
    assert.equal(needsBackgroundObjectUpgrade(moved), false);
    assert.equal(store.finishBackgroundObjects(project, job.id, ready.revision, split).revision, moved.revision);
    const edited = store.save(project, job.id, moved.revision, ready.review.map((r,i) => i === 2 ? { ...r, x: 9, hidden: true } : r));
    store.cacheExport(project, job.id, edited.revision, Buffer.from('old'));
    const result = store.finishBackgroundObjects(project, job.id, edited.revision, split);
    assert.deepEqual(result.review.map(r=>r.name), ['Base color','Upper border','Lower border','Logo']);
    assert.deepEqual(result.review.at(-1), edited.review.at(-1));
    assert.deepEqual(Buffer.from(store.layerImage(project, job.id, 1)), image);
    assert.equal(store.cachedExport(project, job.id, result.revision), null);
    assert.equal(store.finishBackgroundObjects(project, job.id, result.revision, split).revision, result.revision);
  } finally { store.close(); }
});

test('removing a lifted object clears its soft shadow inside and beyond the ink and preserves matching print', async () => {
  const image = await sharp({ create: { width: 40, height: 30, channels: 4, background: '#fff' } }).png().toBuffer();
  const parts = [{ left: 80, top: 65, width: 40, height: 30, image }];
  for (const tone of [[5, 34, 125], [163, 47, 82]]) {
    const guide = field(tone), plate = { ...guide, data: Buffer.from(guide.data) };
    for (let y = 40; y < 120; y++) for (let x = 55; x < 145; x++) {
      if (x >= 115 && x <= 118) continue;
      const strength = Math.max(0, 1 - Math.hypot((x - 100) / 45, (y - 80) / 40));
      for (let c = 0; c < 3; c++) {
        const k = 4 * (y * width + x) + c;
        plate.data[k] = Math.round(plate.data[k] * (1 - .4 * strength));
      }
    }
    assert.equal(await cleanPackedBackdrop(plate, guide, parts, tone), true);
    for (const [x, y] of [[100, 80], [100, 61]]) {
      assert.ok(pixel(plate.data, x, y).every((v, c) => Math.abs(v - pixel(guide.data, x, y)[c]) <= 5));
    }
    for (const [x, y] of [[1, 1], [42, 80], [117, 80], [100, 8]]) {
      assert.deepEqual(pixel(plate.data, x, y), pixel(guide.data, x, y));
    }
    const baseline = Buffer.from(guide.data);
    assert.equal(await cleanPackedBackdrop(guide, { ...guide, data: baseline }, parts, tone), false);
    assert.deepEqual(guide.data, baseline);
  }
});

test('repairing a saved ground preserves edits, refreshes the PSD and only advances its revision once', async () => {
  const store = openJobStore(':memory:');
  try {
    const image = await sharp({ create: { width: 10, height: 10, channels: 4, background: '#fff' } }).png().toBuffer();
    const fixed = await sharp(image).negate({ alpha: false }).png().toBuffer();
    const project = 'local', job = store.prepare(project, 'test', image, 10, 10, Date.now() + 60000, 'vela');
    const base = { id: 0, name: 'Canvas', group: '', left: 0, top: 0, width: 10, height: 10, image, originalLayout: true };
    const design = { ...base, id: 7, name: 'Background artwork', group: 'Background Design', detailImage: image };
    const mark = { ...base, id: 3, name: 'Logo', group: 'Logos' };
    const ready = await store.finishObjectFrame(project, job.id, store.claim(project, job.id), [base, design, mark]);
    const edited = store.save(project, job.id, ready.revision, ready.review.map(row => row.ids.includes(3) ? { ...row, x: 7, hidden: true } : row));
    store.cacheExport(project, job.id, edited.revision, Buffer.from('old export'));
    const result = store.finishPackedBackdrop(project, job.id, { id: 7, image: fixed });
    assert.equal(result.revision, edited.revision + 1);
    assert.deepEqual(result.review, edited.review);
    assert.equal(store.cachedExport(project, job.id, result.revision), null);
    assert.deepEqual(Buffer.from(store.layerImage(project, job.id, 7, true)), fixed);
    assert.deepEqual(Buffer.from(store.layerImage(project, job.id, 3)), image);
    assert.equal(store.finishPackedBackdrop(project, job.id, null).revision, result.revision);
  } finally { store.close(); }
});
