import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import sharp from 'sharp';
import { openJobStore } from '../src/lib/objectLayers/store.mjs';
import { BACKGROUND_DESIGN, layerError } from '../src/lib/objectLayers/review.mjs';
import { layerOutputDocument, renderToolSource } from '../src/lib/objectLayers/photoshop.mjs';
import { sheetOutputScale } from '../src/lib/objectLayers/sheetOutput.mjs';

test('tools open the selected artwork in the corresponding workspace and reuse its saved project', async t => {
  const store = openJobStore(':memory:');
  t.after(() => store.close());
  const source = await sharp({ create: { width: 12, height: 10, channels: 4, background: 'navy' } }).png().toBuffer();
  const project = { id: 'artwork', name: 'Poster' }, user = { id: 'designer' };
  const job = store.prepare(project.id, 'Separation', source, 12, 10, Date.now() + 60000, 'vela');
  store.finishSheet(project.id, job.id, store.claim(project.id, job.id), [
    { id: 0, name: 'Base', group: '', left: 0, top: 0, width: 12, height: 10, image: source },
    { id: 1, name: 'Crest', group: 'Logos', left: 3, top: 3, width: 4, height: 5,
      image: await sharp({ create: { width: 4, height: 5, channels: 4, background: 'gold' } }).png().toBuffer() },
  ]);
  const records = new Map(), uploads = [];
  const handler = (await readFile(new URL('../src/app/api/object-layers/tool/route.js', import.meta.url), 'utf8'))
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  const post = vm.runInNewContext(handler + '\nPOST', {
    Response, URL, createHash, randomUUID, BACKGROUND_DESIGN, layerError,
    renderToolSource, sheetOutputScale, layerOutputDocument, jobStore: () => store,
    objectProject: request => ({ project, user, params: new URL(request.url).searchParams }),
    enforceRateLimit: () => ({ success: true }), errorResponse: error => { throw error; },
    uploadToR2: async (png, key) => { uploads.push(await sharp(png).metadata()); return 'https://example.test/' + key; },
    createLogoState: (_user, _id, jobs) => ({ jobs }),
    adminSupabase: { from: () => ({
      select() { return this; }, eq(key, value) { this[key] = value; return this; },
      maybeSingle() { return { data: records.get(this.id) }; },
      insert(record) { records.set(record.id, record); return {}; },
    }) },
  });
  const open = (tool, revision = 1) => post(new Request('http://localhost/api/object-layers/tool?' +
    new URLSearchParams({ job: job.id, target: '1', tool, revision }), { method: 'POST' })).then(reply => reply.json());
  for (const [tool, type, path, suffix] of [
    ['upscale', 'upscale', '/workspace/', ''], ['background', 'bg_remover', '/bg-remover/', ''],
    ['edit', 'logo', '/workspace/', '?tool=ai-edit'], ['vectorize', 'logo', '/logo-studio/', '#vectorize'],
  ]) {
    const { href } = await open(tool);
    const record = [...records.values()].at(-1);
    assert.equal(href, path + record.id + suffix);
    assert.equal(record.trace_type, type);
    assert.equal(record.user_id, user.id);
    assert.equal(record.generated_image_url, tool === 'edit' ? record.original_image_url : undefined);
    if (tool === 'vectorize') assert.equal(record.canvas_data.jobs[0].url, record.original_image_url);
    assert.deepEqual(await open(tool), { href });
  }
  assert.equal(records.size, 4);
  assert.equal(uploads.length, 4);
  assert.ok(uploads.every(image => image.width === 8 && image.height === 10));
  await assert.rejects(open('edit', 0), /artwork changed/);
  await assert.rejects(open('missing'), /Unknown artwork tool/);
});
