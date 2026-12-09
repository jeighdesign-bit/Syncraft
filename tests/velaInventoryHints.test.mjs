import test from 'node:test';
import assert from 'node:assert/strict';
import { inventoryPrompt, nameInventoryLayers, normalizeLunaInventory } from '../src/lib/objectLayers/layerInventory.mjs';
import { MAX_VELA_OBJECTS } from '../src/lib/objectLayers/review.mjs';
import { regenerateSheet } from '../src/lib/objectLayers/velaSheet.mjs';
import { sheetFixture } from './helpers/velaSheetFixture.mjs';

const number = { group: 'Numbers', name: '18', box: [250, 300, 470, 460] };

test('inventory accepts bounded canvas boxes and known roles, and treats quoted artwork text as data', () => {
  const name = 'Team "North"';
  const item = { ...number, name, group: 'Team names', instruction: 'extra property' };
  const normalized = normalizeLunaInventory({ items: [item] });
  const hints = JSON.parse(inventoryPrompt(normalized.items).split('\n').at(-1));
  assert.deepEqual(hints, [{ group: 'Team names', name, box: number.box, color: '#ff0000' }]);
  for (const bad of [
    null, { group: 'Base' }, { ...number, name: '   ' }, { ...number, name: 'A\nB' },
    { ...number, name: 'A'.repeat(81) }, { ...number, box: [0, 8, 25, 7] },
    { ...number, box: [0, 0, 1001, 900] }, { ...number, box: [0, 0.5, 2, 2] },
  ]) assert.equal(normalizeLunaInventory({ items: [bad] }), null);
  assert.equal(normalizeLunaInventory({ items: Array(MAX_VELA_OBJECTS + 1).fill(number) }), null);
  assert.deepEqual(normalizeLunaInventory({ items: [] }), { items: [] });
  assert.equal(inventoryPrompt([]), '');
});

test('unconfirmed or ambiguous inventory boxes cannot change groups, invent objects, or rename the base', () => {
  const bounding = { left: 25, top: 30, width: 22, height: 16 };
  const parts = [
    { ...bounding, id: 0, group: '', name: 'Base artwork' },
    { ...bounding, id: 1, group: 'Background Design', name: 'Base shading' },
    { ...bounding, id: 2, group: 'Numbers', name: 'Jersey number' },
    { ...bounding, id: 3, group: 'Logos', name: 'Logo' },
  ];
  const hints = [number, { ...number, name: 'Football', group: 'Background Design' },
    { ...number, group: 'Graphics' }, { ...number, box: [0, 0, 20, 20], group: 'Logos' }];
  assert.deepEqual(nameInventoryLayers(parts, hints, 100, 100).map(part => part.name),
    ['Base artwork', 'Base shading', '18', 'Logo']);
  assert.deepEqual(nameInventoryLayers(parts, [number, { ...number, name: '81' }], 100, 100), parts);
  const candidates = [...parts, { ...parts[2], id: 4, left: 27, name: 'Jersey number 2' }];
  assert.deepEqual(nameInventoryLayers(candidates, [number], 100, 100), candidates);
});

test('a registered VELA sheet uses inventory names only on matching masks and keeps all cutouts intact', async () => {
  const source = await sheetFixture();
  const model = 'gpt-image-2.6-sunburst';
  const baseline = await regenerateSheet(source.source, { model, edit: source.edit });
  const inventory = { items: source.items.map(part => ({
    name: part.name, group: part.group,
    box: [part.left / source.width, part.top / source.height, (part.left + part.width) / source.width,
      (part.top + part.height) / source.height].map(fraction => Math.round(fraction * 1000)),
  })) };
  inventory.items.push({ group: 'Graphics', name: 'Absent motif', box: [0, 0, 80, 80] });
  let calls = 0;
  const parts = await regenerateSheet(source.source, { model, inventory, edit: async args => {
    calls++;
    assert.match(args.prompt, /Candidate objects/);
    assert.match(args.prompt, /"name":"RAYS"/);
    return source.edit(args);
  } });
  assert.equal(calls, 1);
  assert.deepEqual(parts.map(({ name, ...part }) => part), baseline.map(({ name, ...part }) => part));
  for (const item of source.items) assert.equal(parts.find(part => part.group === item.group).name, item.name);
});
