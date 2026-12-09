import sharp from 'sharp';
import { groupPrintedPatterns } from './printedPatterns.mjs';
import { BACKGROUND_DESIGN, MAX_VELA_OBJECTS, layerError } from './review.mjs';
import { MAX_LAYER_PIXELS } from './sheetOutput.mjs';
import { edgeInk, refineLayerEdges } from './layerEdges.mjs';
import { transferTone } from './edgeFootprint.mjs';
import { pixelDifference, recoverRegisteredGround, solidBackgroundFill } from './registeredGround.mjs';

// Each instance color is one layer, even for disconnected glyphs or a motif
// with holes. The order also establishes the default PSD folder/stack order.
export const layerPalette = [
  { group: BACKGROUND_DESIGN, name: 'Design motif', colors: [
    '#ffff00', '#b5bd00', '#807800', '#ff8000', '#ffbf80', '#9f6020',
    '#ff4080', '#993350', '#80ff00', '#408020', '#bf40ff', '#408080',
    '#009940', '#4050af', '#a073e8', '#d6dfb0', '#ee9cc3', '#487243',
  ] },
  { group: 'Graphics', name: 'Graphic', colors: ['#00ffff', '#009999', '#80ffff', '#005577'] },
  { group: 'Team names', name: 'Team name', colors: ['#ff0000', '#aa0000', '#ff8080'] },
  { group: 'Numbers', name: 'Jersey number', colors: ['#00ff00', '#009900', '#80ff80'] },
  { group: 'Logos', name: 'Logo', colors: ['#0000ff', '#000099', '#8080ff', '#4040bc'] },
  { group: 'Text', name: 'Text', colors: ['#ff00ff', '#990099', '#ff80ff'] },
];
const slots = layerPalette.flatMap(({ name, group, colors }) => colors.map(hex => ({
  name, group, rgb: [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16)),
})));
const palette = [[0, 0, 0], ...slots.map(slot => slot.rgb)];
const INVALID = 255;

export function decodeLayerMap(map, width) {
  const owners = new Uint8Array(map.length / 4);
  const cache = new Int16Array(32768).fill(-1);
  let invalid = 0;
  for (let p = 0; p < owners.length; p++) {
    const i = p * 4, r = map[i], g = map[i + 1], b = map[i + 2];
    if (map[i + 3] < 128) { invalid++; continue; }
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let id = cache[key];
    if (id < 0) {
      let best = 64 ** 2;
      id = INVALID;
      for (let j = 0; j < palette.length; j++) {
        const [red, green, blue] = palette[j];
        const d = (r - red) ** 2 + (g - green) ** 2 + (b - blue) ** 2;
        if (d < best) { best = d; id = j; }
      }
      cache[key] = id;
    }
    if (id === INVALID) invalid++;
    else owners[p] = id;
  }
  if (invalid > Math.max(4, owners.length * .04)) throw layerError('VELA did not return a readable layer map. Retry this artwork.');
  // Blending a bright mask into black can pass through another slot's exact
  // shade. A real instance has a two-dimensional interior; a fringe does not.
  const interior = new Uint32Array(palette.length);
  for (let p = width + 1; p < owners.length - width - 1; p++) {
    const id = owners[p], x = p % width;
    if (id && x > 0 && x + 1 < width && owners[p - 1] === id && owners[p + 1] === id &&
        owners[p - width] === id && owners[p + width] === id) interior[id]++;
  }
  for (let p = 0; p < owners.length; p++) {
    const id = owners[p];
    if (!id || interior[id] >= 3) continue;
    owners[p] = 0;
    const x = p % width;
    const neighbours = [x > 0 ? p - 1 : -1, x + 1 < width ? p + 1 : -1, p - width, p + width];
    for (const n of neighbours) {
      const other = owners[n];
      if (other && interior[other] >= 3 && slots[other - 1].group === slots[id - 1].group) {
        owners[p] = other;
        break;
      }
    }
  }
  return owners;
}

export async function assembleDirectLayers(source, original, plate, owners, width, height, ownerNames = new Map()) {
  const regions = slots.map(() => ({ left: width, top: height, right: -1, bottom: -1, count: 0, changed: 0 }));
  let unmarked = 0, unmarkedDifference = 0;
  for (let p = 0; p < owners.length; p++) {
    const i = p * 4;
    if (!original[i + 3]) continue;
    const difference = pixelDifference(original, i, plate, i);
    if (!owners[p]) { unmarked++; unmarkedDifference += difference; continue; }
    const region = regions[owners[p] - 1], x = p % width, y = Math.floor(p / width);
    region.left = Math.min(region.left, x); region.top = Math.min(region.top, y);
    region.right = Math.max(region.right, x); region.bottom = Math.max(region.bottom, y);
    region.count++;
    if (difference > 24) region.changed++;
  }
  // The exposed background can change color even with perfectly registered
  // masks. In that case use the original to verify both the masks and fill.
  const recovered = unmarked && unmarkedDifference / unmarked > 45
    ? recoverRegisteredGround(original, plate, owners, width, height, regions)
    : null;
  if (recovered && !recovered.size) {
    throw Object.assign(layerError('VELA could not align editable layers with the original artwork.'), { code: 'VELA_UNREGISTERED_SHEET' });
  }
  const detected = [];
  let pixels = width * height;
  let retained = 0;
  const counts = new Map();
  for (const [index, region] of regions.entries()) {
    if (region.count < Math.max(6, width * height * .000015)) continue;
    const { group } = slots[index];
    const name = ownerNames.get(index + 1) || slots[index].name;
    const w = region.right - region.left + 1, h = region.bottom - region.top + 1;
    // Ignore stray anti-aliasing colors between touching instances.
    if (region.count < w * h * .003) continue;
    let fill = null;
    if (recovered && !recovered.has(index + 1)) {
      retained++;
      continue;
    }
    if (!recovered && region.changed < region.count * .08) {
      fill = solidBackgroundFill(original, owners, width, height, region, index + 1);
      if (fill === null) {
        retained++;
        continue;
      }
    }
    pixels += w * h;
    if (pixels > MAX_LAYER_PIXELS || detected.length >= MAX_VELA_OBJECTS) throw layerError('The VELA sheet exceeds the supported layer count or size. Retry with a smaller artwork section.');
    const count = (counts.get(name) || 0) + 1;
    counts.set(name, count);
    detected.push({ owner: index + 1, fill, id: detected.length + 1, name: count === 1 ? name : name + ' ' + count,
      group, left: region.left, top: region.top, width: w, height: h });
  }
  const layers = groupPrintedPatterns(owners, width, height, detected);
  const base = { id: 0, name: 'Base artwork', group: '', left: 0, top: 0, width, height };
  if (layers.some(layer => layer.group === BACKGROUND_DESIGN)) base.visibleDesignCutouts = true;
  if (retained && !layers.length) throw layerError('VELA kept all detected objects on the background. Retry generation to separate them.');
  if (retained) base.retainedObjectCount = retained;
  if (!layers.length) return [{ ...base, image: source }];

  const { backgroundAt, soft } = recovered
    ? { backgroundAt: () => -1, soft: new Uint8Array(owners.length) }
    : refineLayerEdges(original, plate, owners, width, height, layers);
  if (layers.reduce((total, part) => total + part.width * part.height, width * height) > MAX_LAYER_PIXELS) {
    throw layerError('The refined layer bounds exceed the supported size. Retry with a smaller artwork section.');
  }
  const repaired = Buffer.from(original), parts = [];
  const png = (data, w, h) => sharp(data, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
  for (const { owner, fill, ...part } of layers) {
    const ink = Buffer.alloc(part.width * part.height * 4);
    for (let y = 0; y < part.height; y++) for (let x = 0; x < part.width; x++) {
      const p = (part.top + y) * width + part.left + x;
      if (owners[p] !== owner) continue;
      const i = p * 4;
      if (!original[i + 3]) continue;
      const sx = part.left + x, sy = part.top + y;
      const plateColor = plate.readUInt32LE(i);
      const estimate = soft[p] ? plateColor : backgroundAt(owner, sx, sy, plateColor, original.readUInt32LE(i));
      const smooth = estimate >= 0 && (plateColor >>> 24) === 255;
      // Design cutouts use only grounded colors. Leave a transparent footprint
      // if the plate contains unsupported detail, preserving the visible source
      // on the cutout. Foreground lettering and logos retain their plate repair.
      const ground = smooth ? estimate : part.group !== BACKGROUND_DESIGN || recovered ? plateColor : 0;
      const under = original[i + 3] === 255 ? (fill ?? ground) : 0;
      repaired.writeUInt32LE(under, i);
      const inkColor = soft[p] === 1
        ? transferTone(original.readUInt32LE(i), under, repaired, i)
        : edgeInk(original, owners, soft, width, height, sx, sy, owner, under);
      ink.writeUInt32LE(inkColor, (y * part.width + x) * 4);
    }
    parts.push({ ...part, image: await png(ink, part.width, part.height) });
  }
  return [{ ...base, image: await png(repaired, width, height) }, ...parts];
}
