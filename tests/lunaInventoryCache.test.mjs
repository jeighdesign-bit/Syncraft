import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openJobStore } from '../src/lib/objectLayers/store.mjs';

const source = Buffer.from('normalized native artwork');
const version = 'gpt-6-luna:v1';
const model = 'vela-image-test';

test('a saved inventory survives a failed VELA edit and a server restart', () => {
  const file = path.join(tmpdir(), 'syncraft-luna-test-' + randomUUID() + '.sqlite');
  const expires = Date.now() + 3_600_000;
  const inventory = [{ name: '88', group: 'Numbers' }];
  let store = openJobStore(file);
  try {
    const { id } = store.prepare('project', 'Artwork', source, 10, 10, expires, model);
    const token = store.claim('project', id);
    assert.equal(store.readInventory('project', id, token, version), null);
    assert.equal(store.cacheInventory('project', id, token, version, inventory), true);
    store.fail('project', id, token, 'VELA edit interrupted');
    store.close();
    store = openJobStore(file);
    assert.equal(store.prepare('project', 'Attached copy', source, 10, 10, expires, model).id, id);
    const retry = store.claim('project', id);
    assert.equal(store.claim('project', id), null);
    assert.equal(store.cacheInventory('project', id, token, version, []), false);
    assert.deepEqual(store.readInventory('project', id, retry, version), inventory);
    assert.equal(store.readInventory('other-project', id, retry, version), null);
    assert.equal(store.cacheInventory('other-project', id, retry, version, []), false);
    assert.equal(store.readInventory('project', id, retry, 'new-planner'), null);
    assert.equal(store.cacheInventory('project', id, retry, 'new-planner', []), true);
    assert.deepEqual(store.readInventory('project', id, retry, 'new-planner'), []);
    assert.equal(store.readInventory('project', id, retry, version), null);
    assert.ok(!JSON.stringify(store.list('project')).includes('new-planner'));
  } finally {
    store.close();
    for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true });
  }
});

test('a changed source or an expired artwork cannot reuse a prior inventory', t => {
  const store = openJobStore(':memory:');
  t.after(() => store.close());
  const expires = Date.now() + 60_000;
  const first = store.prepare('project', 'Original', source, 10, 10, expires, model);
  const token = store.claim('project', first.id);
  store.cacheInventory('project', first.id, token, version, []);
  const changed = store.prepare('project', 'Edited', Buffer.from('edited artwork'), 10, 10, expires, model);
  const otherToken = store.claim('project', changed.id);
  assert.equal(store.readInventory('project', changed.id, otherToken, version), null);
  t.mock.method(Date, 'now', () => expires);
  assert.equal(store.readInventory('project', first.id, token, version), null);
  assert.equal(store.cacheInventory('project', first.id, token, version, []), false);
  store.purge();
  assert.equal(store.list('project').length, 0);
});
