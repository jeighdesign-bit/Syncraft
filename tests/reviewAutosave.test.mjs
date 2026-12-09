import test from 'node:test';
import assert from 'node:assert/strict';
import { openJobStore } from '../src/lib/objectLayers/store.mjs';
import { createReviewAutosave } from '../src/lib/objectLayers/reviewAutosave.mjs';

const change = (rows, id, patch) => rows.map(row => row.ids.includes(id) ? { ...row, ...patch } : row);
function fixture(t) {
  const store = openJobStore(':memory:'), project = 'autosave-test';
  t.after(() => store.close());
  const prepared = store.prepare(project, 'Test', Buffer.from('input'), 10, 10, Date.now() + 60000, 'vela');
  const parts = ['Base color', 'Upper border', 'Lower border'].map((name, id) => ({
    id, name, group: id ? 'Background Design' : '', left: 0, top: 0, width: 10, height: 10, image: Buffer.from('pixels'),
  }));
  store.finishSheet(project, prepared.id, store.claim(project, prepared.id), parts);
  const drafts = new Map(), storage = {
    getItem: key => drafts.get(key) ?? null, setItem: (key, value) => drafts.set(key, value), removeItem: key => drafts.delete(key),
  };
  const read = () => store.get(project, prepared.id);
  const save = (rev, rows) => store.save(project, prepared.id, rev, rows);
  function open(write = save) {
    const editor = createReviewAutosave({ job: read(), key: prepared.id, storage, read, write,
      onStatus() {}, onSaved() {}, onRebase() {} });
    editor.start();
    t.after(() => editor.stop());
    return editor;
  }
  return { read, save, open, drafts };
}

test('rapid drag, visibility, undo and redo serialize before export or leaving', async t => {
  const { open, read, save, drafts } = fixture(t);
  const calls = [], gates = [];
  const editor = open(async (rev, rows) => {
    calls.push(rev);
    await new Promise(resolve => gates.push(resolve));
    return save(rev, rows);
  });
  const moved = change(editor.rows, 1, { x: 44, y: -12 });
  const hidden = change(moved, 0, { designGroupHidden: true });
  editor.edit(moved);
  editor.edit(hidden);
  editor.edit(moved);
  editor.edit(hidden);
  const exporting = editor.flush(), leaving = editor.leave();
  assert.deepEqual(calls, [1]);
  gates.shift()();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [1,2]);
  gates.shift()();
  assert.equal((await exporting).revision, 3);
  await leaving;
  assert.deepEqual(read().review, editor.rows);
  assert.equal(drafts.size, 0);
});

test('after a failed save, reopening automatically restores the latest edit, including an undo', async t => {
  const { open, read, drafts, save } = fixture(t);
  const editor = open((rev, rows) => {
    save(rev, rows); // The server received the edit, but the response was lost.
    throw new TypeError('Disconnected');
  });
  const original = editor.rows;
  editor.edit(change(original, 1, { x: 75 }));
  editor.edit(original);
  await editor.leave();
  editor.stop();
  assert.equal(drafts.size, 1);
  assert.equal(read().review[1].x, 75);
  const reopened = open();
  await reopened.flush();
  assert.deepEqual(read().review, original);
  assert.equal(drafts.size, 0);
});

test('another tab editing a different layer survives a revision conflict', async t => {
  const { open, read } = fixture(t);
  const first = open(), second = open();
  first.edit(change(first.rows, 1, { tint: '#ffffff' }));
  await first.flush();
  second.edit(change(second.rows, 2, { name: 'Wave', hidden: true }));
  await second.flush();
  assert.equal(read().review[1].tint, '#ffffff');
  assert.equal(read().review[2].name, 'Wave');
  assert.equal(read().review[2].hidden, true);
});
