import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createDurableJobStore } from '../src/lib/objectLayers/durableStore.mjs';

test('Separate Art resumes across instances, claims once and streams assets from durable storage', async () => {
  const objects = new Map();
  let revision = 0, conflicts = 0;
  const storage = {
    async get(path) {
      return objects.get(path);
    },
    async put(path, bytes, { ifMatch, ifNoneMatch }) {
      const current = objects.get(path);
      if ((ifNoneMatch && current) || (ifMatch && current?.etag !== ifMatch)) {
        if (ifMatch) conflicts++;
        return false;
      }
      objects.set(path, { bytes, etag: String(++revision) });
      return true;
    },
  };
  const secret = randomBytes(32).toString('base64');
  const projectId = 'project-one';
  const create = (id = projectId, scope = 'production', key = secret) =>
    createDurableJobStore({ projectId: id, scope, secret: key, storage });
  const first = create(), second = create();
  const source = Buffer.from('private source artwork');
  const layer = Buffer.from('private rendered layer');
  const args = [projectId, 'Upscaled artwork', source, 10, 20, Date.now() + 60_000, 'vela-model'];
  const [draft, concurrentDraft] = await Promise.all([first.prepare(...args), second.prepare(...args)]);
  assert.equal(draft.id, concurrentDraft.id);
  const claims = await Promise.all([first.claim(projectId, draft.id), second.claim(projectId, draft.id)]);
  const [token] = claims.filter(Boolean);
  assert.equal(claims.filter(Boolean).length, 1);
  assert.ok(conflicts > 0);
  await first.beginGeneration(projectId, draft.id, token, { layout: 'original' });
  await first.finishGeneration(draft.id, token, { status: 'provider_pending', requestId: 'saved-request' });
  assert.ok((await second.get(projectId, draft.id)).resumeSeparation);
  assert.equal((await second.generationLog(projectId, draft.id))[0].response.requestId, 'saved-request');
  await first.stageNativeLayers(projectId, draft.id, token, [
    { id: 0, width: 10, height: 20, left: 0, top: 0, name: 'Base', group: '', originalLayout: true, image: layer },
  ]);
  assert.equal(await second.hasStagedNativeLayers(projectId, draft.id), true);
  await assert.rejects(second.assets(projectId, draft.id), /Finish separating/);
  const ready = await second.publishNativeLayers(projectId, draft.id, token);
  assert.equal(ready.state, 'ready');
  assert.equal((await create().list(projectId, { upscaledOnly: true })).length, 1);
  assert.deepEqual(await second.source(projectId, draft.id), source);
  assert.deepEqual(await first.layerImage(projectId, draft.id, 0), layer);
  assert.deepEqual((await second.assets(projectId, draft.id)).parts[0].image, layer);
  const psd = Buffer.from('private PSD export');
  await first.cacheExport(projectId, draft.id, ready.revision, psd);
  assert.deepEqual(await create().cachedExport(projectId, draft.id, ready.revision), psd);
  const edited = await second.save(projectId, draft.id, ready.revision, [{ ...ready.review[0], name: 'Updated base' }]);
  assert.equal(edited.revision, ready.revision + 1);
  assert.equal(await first.cachedExport(projectId, draft.id, ready.revision), null);
  assert.deepEqual(await create('other-project').list('other-project'), []);
  assert.deepEqual(await create(projectId, 'preview').list(projectId), []);
  await assert.rejects(create(projectId, 'production', randomBytes(32).toString('base64')).list(projectId));
  for (const result of objects.values()) {
    assert.ok(!result.bytes.includes(source));
    assert.ok(!result.bytes.includes(layer));
    assert.ok(!result.bytes.includes(psd));
  }
});
