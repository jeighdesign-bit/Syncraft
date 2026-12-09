import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { analyzeLayerInventory } from '../src/lib/objectLayers/lunaInventory.mjs';

const key = 'test-server-key';
const items = [
  { group: 'Team names', name: 'IONIC', box: [200, 500, 700, 600] },
  { group: 'Logos', name: 'IONIC crest', box: [780, 100, 900, 185] },
  { group: 'Numbers', name: '88', box: [330, 620, 660, 790] },
  { group: 'Background Design', name: 'Upper halftone field', box: [420, 1, 1000, 220] },
];
const source = await sharp({ create: { width: 768, height: 1376, channels: 4, background: '#fff' } }).png().toBuffer();

function result(content, status = 'completed') {
  return Response.json({ status, output: [
    { type: 'reasoning', summary: [] },
    { type: 'message', role: 'assistant', content },
  ] });
}

const output = value => [{ type: 'output_text', text: JSON.stringify(value) }];

test('Luna sends a single server-side vision request and returns bounded, typed layer descriptions', async () => {
  let calls = 0;
  const inventory = await analyzeLayerInventory(source, { apiKey: key, fetchImpl: async (url, options) => {
    calls++;
    assert.equal(url, 'https://api.openai.com/v1/responses');
    assert.equal(options.headers.Authorization, 'Bearer ' + key);
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.ok(options.signal instanceof AbortSignal);
    const body = JSON.parse(options.body);
    assert.equal(body.model, 'gpt-6-luna');
    assert.equal(body.service_tier, 'default');
    assert.equal(body.store, false);
    assert.equal(body.reasoning.effort, 'none');
    assert.ok(body.max_output_tokens > 0 && body.max_output_tokens <= 1600);
    assert.equal(body.text.format.type, 'json_schema');
    assert.equal(body.text.format.strict, true);
    assert.deepEqual(body.text.format.schema.properties.items.items.required, ['group', 'name', 'box']);
    assert.equal(body.input.length, 1);
    const [image] = body.input[0].content;
    assert.equal(image.type, 'input_image');
    assert.equal(image.detail, 'high');
    const preview = await sharp(Buffer.from(image.image_url.split(',')[1], 'base64')).metadata();
    assert.deepEqual([preview.width, preview.height], [768, 1376]);
    return result(output({ items }));
  } });
  assert.equal(calls, 1);
  assert.deepEqual(inventory.items, items);
});

test('an upscaled source is sampled once at the same aspect ratio and a plain base can return no hints', async () => {
  const upscaled = await sharp(source).resize(1536, 2752).png().toBuffer();
  const inventory = await analyzeLayerInventory(upscaled, { apiKey: key, fetchImpl: async (_, { body }) => {
    const [{ image_url }] = JSON.parse(body).input[0].content;
    const preview = await sharp(Buffer.from(image_url.split(',')[1], 'base64')).metadata();
    assert.equal(preview.height, 1408);
    assert.ok(Math.abs(preview.width / preview.height - 1536 / 2752) < .001);
    return result(output({ items: [] }));
  } });
  assert.deepEqual(inventory, { items: [] });
});

test('Luna failures and incomplete or malformed output never become trusted inventory', async t => {
  const cases = {
    refused: () => result([{ type: 'refusal', refusal: 'example private content' }]),
    incomplete: () => result(output({ items }), 'incomplete'),
    'non-JSON response': () => new Response('<html>example private content</html>'),
    'malformed JSON output': () => result([{ type: 'output_text', text: '{' }]),
    'unsupported group': () => result(output({ items: [{ ...items[0], group: 'Base' }] })),
    'invalid box': () => result(output({ items: [{ ...items[0], box: [0, 200, 500, 100] }] })),
    unauthorized: () => new Response('example private content', { status: 401 }),
    interrupted: () => { throw new Error('example private content'); },
  };
  for (const [name, respond] of Object.entries(cases)) await t.test(name, async () => {
    let calls = 0;
    await assert.rejects(analyzeLayerInventory(source, { apiKey: key, fetchImpl: () => {
      calls++;
      return respond();
    } }), error => /Luna/.test(error.message) && !error.message.includes('private content'));
    assert.equal(calls, 1);
  });
});
