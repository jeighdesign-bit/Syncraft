import test from 'node:test';
import assert from 'node:assert/strict';
import { BACKGROUND_DESIGN, backgroundDesignRows, canonicalLayerGroup, initialReview, isLayerHidden,
  moveLayerRows, sheetStackRows, validateReview } from '../src/lib/objectLayers/review.mjs';

const objects = [
  { id: 0, name: 'Base artwork', group: 'Background design' },
  { id: 1, name: 'Upper ribbon', group: 'Background design' },
  { id: 2, name: 'Lettering', group: 'Text' },
  { id: 3, name: 'Lower halftone', group: 'Background Design' },
];

test('a legacy base is independent and nonadjacent motifs share the same design folder', () => {
  const rows = initialReview(objects);
  assert.equal(canonicalLayerGroup(rows[0]), '');
  assert.equal(canonicalLayerGroup(rows[1]), BACKGROUND_DESIGN);
  assert.deepEqual(sheetStackRows(rows).map(row => row.name), ['Base artwork', 'Upper ribbon', 'Lower halftone', 'Lettering']);
  assert.deepEqual(backgroundDesignRows(rows.slice(0, 3)), [rows[1]]);
  const independent = moveLayerRows(rows, { id: 1, x: 9, y: 3 }, []);
  const moved = moveLayerRows(independent, { id: 3, x: -2, y: 11 }, backgroundDesignRows(independent));
  assert.deepEqual(moved.map(row => [row.x || 0, row.y || 0]), [[0, 0], [7, 14], [0, 0], [-2, 11]]);
});

test('folder visibility survives saving and showing the folder restores individual eyes', () => {
  const rows = initialReview(objects);
  rows[0].designGroupHidden = true;
  rows[3].hidden = true;
  const saved = validateReview(rows, objects);
  assert.deepEqual(saved.map(row => isLayerHidden(row, saved[0].designGroupHidden)), [false, true, false, true]);
  saved[0].designGroupHidden = false;
  const restored = validateReview(saved, objects);
  assert.deepEqual(restored.map(row => isLayerHidden(row, restored[0].designGroupHidden)), [false, false, false, true]);
  assert.equal(Object.hasOwn(restored[0], 'designGroupHidden'), false);
  restored[1].designGroupHidden = true;
  assert.throws(() => validateReview(restored, objects), /folder visibility/);
});
