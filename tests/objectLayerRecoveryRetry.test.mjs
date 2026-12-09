import assert from 'node:assert/strict';
import test from 'node:test';
import { openJobStore } from '../src/lib/objectLayers/store.mjs';
import { needsRecoveredDesignUpgrade } from '../src/lib/objectLayers/review.mjs';
import { upgradeRecoveredDesign } from '../src/lib/objectLayers/upgradeRecoveredDesign.mjs';

const project = 'jersey';
const model = 'vela';
const source = Buffer.from('native source');
const parts = [
  { id: 0, left: 0, top: 0, width: 30, height: 40, name: 'Base artwork', group: '', image: source },
  { id: 1, left: 3, top: 7, width: 5, height: 3, name: 'Chest mark', group: 'Graphics', image: Buffer.from('mark') },
];

test('a clean background receives its own version, preserving the prior PSD, moved artwork and foreground details', async t => {
  const store = openJobStore(':memory:');
  t.after(() => store.close());
  const job = store.prepare(project, 'Generated artwork', source, 30, 40, Date.now() + 60_000, model);
  const base = { ...parts[0], sourceDesignChecked: true, sourceRecovered: true };
  const oldWave = { ...parts[1], id: 5, group: 'Background Design', name: 'Lower texture' };
  const crest = { ...parts[1], name: 'Right crest', detailImage: Buffer.from('HD logo') };
  const number = { ...parts[1], id: 2, name: 'Jersey number' };
  store.finishSheet(project, job.id, store.claim(project, job.id), [base, oldWave, crest, number]);
  const { review } = store.get(project, job.id);
  review[1].x = 100;
  review[1].hidden = true;
  review[2] = { ...review[2], ids: [1, 2], x: 15, name: 'Sponsor marks', tint: '#456abc' };
  review.pop();
  const saved = store.save(project, job.id, 1, review);
  const oldPsd = Buffer.from('prior exported document');
  store.cacheExport(project, job.id, saved.revision, oldPsd);
  const lower = { ...oldWave, id: 3, name: 'Lower patterned panel', image: Buffer.from('new visible panel') };
  const copy = store.saveVisibleDesignVersion(project, job.id, [{ ...base, visibleDesignCutouts: true }, lower, crest, number]);
  assert.notEqual(copy.id, job.id);
  assert.match(copy.label, /Visible cutouts/);
  assert.equal(needsRecoveredDesignUpgrade(copy), false);
  assert.deepEqual(copy.review.slice(2), saved.review.slice(2));
  assert.equal(copy.review[1].x, undefined);
  assert.equal(copy.review[1].hidden, undefined);
  const previous = store.get(project, job.id);
  assert.equal(needsRecoveredDesignUpgrade(previous), false);
  assert.deepEqual(previous.review, saved.review);
  assert.equal(previous.revision, saved.revision);
  assert.deepEqual(store.cachedExport(project, job.id, saved.revision), oldPsd);
  assert.equal(store.cachedExport(project, copy.id, copy.revision), null);
  assert.deepEqual(store.assets(project, copy.id, true).parts.map(p => p.image.toString()),
    ['native source', 'new visible panel', 'HD logo', 'mark']);
  assert.equal((await upgradeRecoveredDesign(store, project, job.id)).id, copy.id);
  assert.equal(store.saveVisibleDesignVersion(project, job.id, null).id, copy.id);
  assert.equal(store.list(project).length, 2);
});

test('a legacy background that cannot be recut remains available without repeated scans', async t => {
  const store = openJobStore(':memory:');
  t.after(() => store.close());
  const job = store.prepare(project, 'Generated artwork', source, 30, 40, Date.now() + 60_000, model);
  store.finishSheet(project, job.id, store.claim(project, job.id),
    [{ ...parts[0], sourceDesignChecked: true }, { ...parts[1], group: 'Background Design' }]);
  assert.equal(needsRecoveredDesignUpgrade(store.get(project, job.id)), true);
  const checked = store.saveVisibleDesignVersion(project, job.id, null);
  assert.equal(needsRecoveredDesignUpgrade(checked), false);
  assert.equal((await upgradeRecoveredDesign(store, project, job.id)).id, job.id);
  assert.equal(store.list(project).length, 1);
  assert.equal(checked.revision, 1);
});

test('upgrading a recovered base preserves edits and native images and invalidates the obsolete PSD', t => {
  const store = openJobStore(':memory:');
  t.after(() => store.close());
  const job = store.prepare(project, 'Saved source', source, 30, 40, Date.now() + 60_000, model);
  const old = [{ ...parts[0], sourceRecovered: true }, parts[1], { ...parts[1], id: 2, name: 'Number' }];
  store.finishSheet(project, job.id, store.claim(project, job.id), old);
  const ready = store.get(project, job.id);
  assert.equal(needsRecoveredDesignUpgrade(ready), true);
  const baseEdits = { x: -19, y: 4, hidden: true, tint: '#201345' };
  const merged = { ...ready.review[1], ids: [1, 2], name: 'Renamed foreground', x: 50 };
  const saved = store.save(project, job.id, ready.revision, [{ ...ready.review[0], name: 'Cloth', ...baseEdits }, merged]);
  store.cacheExport(project, job.id, saved.revision, Buffer.from('old PSD'));

  const base = { ...old[0], name: 'Background color', image: Buffer.from('solid') };
  const wave = { ...old[1], id: 3, name: 'Waves', group: 'Background Design', image: Buffer.from('wave') };
  const updated = store.finishRecoveredDesign(project, job.id, base, [wave]);
  assert.equal(updated.revision, saved.revision + 1);
  assert.equal(needsRecoveredDesignUpgrade(updated), false);
  assert.equal(store.cachedExport(project, job.id, updated.revision), null);
  assert.equal(store.cachedExport(project, job.id, saved.revision), null);
  assert.deepEqual(updated.review, [
    saved.review[0], { ids: [3], name: 'Waves', group: 'Background Design', fill: false, ...baseEdits }, merged,
  ]);
  assert.deepEqual(store.assets(project, job.id).parts.map(part => [part.id, part.image.toString()]),
    [[0, 'solid'], [3, 'wave'], [1, 'mark'], [2, 'mark']]);
  assert.throws(() => store.save(project, job.id, saved.revision, saved.review), { status: 409 });
  store.cacheExport(project, job.id, updated.revision, Buffer.from('updated PSD'));
  assert.deepEqual(store.finishRecoveredDesign(project, job.id, base, [wave]), updated);
  assert.deepEqual(store.cachedExport(project, job.id, updated.revision), Buffer.from('updated PSD'));
});

test('an unsupported recovered base is checked once and keeps its saved PSD and revision', t => {
  const store = openJobStore(':memory:');
  t.after(() => store.close());
  const job = store.prepare(project, 'Flat source', source, 30, 40, Date.now() + 60_000, model);
  const base = { ...parts[0], sourceRecovered: true };
  store.finishSheet(project, job.id, store.claim(project, job.id), [base, parts[1]]);
  store.cacheExport(project, job.id, 1, Buffer.from('same PSD'));
  const checked = store.finishRecoveredDesign(project, job.id, base, []);
  assert.equal(checked.revision, 1);
  assert.equal(needsRecoveredDesignUpgrade(checked), false);
  assert.deepEqual(store.cachedExport(project, job.id, 1), Buffer.from('same PSD'));
  assert.deepEqual(store.layerImage(project, job.id, 0), new Uint8Array(source));
});

test('a recovered composition retains saved edits and exports while a separate VELA attempt reuses its inventory', t => {
  const store = openJobStore(':memory:');
  t.after(() => store.close());
  const expiry = Date.now() + 60_000;
  const first = store.prepare(project, 'Generated artwork', source, 30, 40, expiry, model);
  const token = store.claim(project, first.id);
  const inventory = { items: [] };
  store.cacheInventory(project, first.id, token, 'luna-v1', inventory);
  store.finishSheet(project, first.id, token, [{ ...parts[0], sourceRecovered: true }, parts[1]]);
  const recovered = store.get(project, first.id);
  assert.equal(recovered.method, 'Source recovery');
  const saved = store.save(project, first.id, recovered.revision, recovered.review.map(row => ({ ...row, x: 5 })));
  const psd = Buffer.from('cached PSD');
  store.cacheExport(project, first.id, saved.revision, psd);

  const draft = store.prepareFromSaved(project, first.id, expiry, model);
  assert.notEqual(draft.id, first.id);
  assert.equal(draft.state, 'prepared');
  assert.equal(draft.revision, 0);
  assert.equal(store.prepareFromSaved(project, first.id, expiry, model).id, draft.id);
  assert.equal(store.prepare(project, 'Generated artwork', source, 30, 40, expiry, model).id, first.id);
  assert.deepEqual(store.get(project, first.id).review, saved.review);
  assert.deepEqual(store.cachedExport(project, first.id, saved.revision), psd);
  assert.throws(() => store.prepareFromSaved('unrelated', first.id, expiry, model), { status: 404 });

  const nextToken = store.claim(project, draft.id);
  assert.equal(store.claim(project, draft.id), null);
  assert.equal(store.readInventory(project, draft.id, nextToken, 'new-model'), null);
  assert.deepEqual(store.readInventory(project, draft.id, nextToken, 'luna-v1'), inventory);
  store.finishSheet(project, draft.id, nextToken, parts);
  assert.equal(store.get(project, draft.id).method, 'VELA object sheet');
  assert.equal(store.prepareFromSaved(project, draft.id, expiry, model).id, draft.id);
  assert.equal(store.prepareFromSaved(project, first.id, expiry, model).id, draft.id);
  assert.equal(store.list(project).length, 2);
});

test('ordinary saved sources still deduplicate and legacy sources still upgrade', t => {
  const store = openJobStore(':memory:');
  t.after(() => store.close());
  const expiry = Date.now() + 60_000;
  const old = store.prepare(project, 'Older source', source, 30, 40, expiry);
  const upgraded = store.prepareFromSaved(project, old.id, expiry, model);
  assert.notEqual(upgraded.id, old.id);
  assert.equal(store.prepareFromSaved(project, upgraded.id, expiry, model).id, upgraded.id);
  store.finishSheet(project, upgraded.id, store.claim(project, upgraded.id), parts);
  assert.equal(store.prepareFromSaved(project, upgraded.id, expiry, model).id, upgraded.id);
  assert.equal(store.list(project).length, 2);
});
