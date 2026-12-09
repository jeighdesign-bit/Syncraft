import { BACKGROUND_DESIGN } from './review.mjs';

// VELA's palette can mark the print correctly without supplying a name. Check
// for repeated small islands on a bounded mask before combining that instance.
function hasRepeatedMarks(owners, stride, layer) {
  const step = Math.max(1, Math.ceil(Math.max(layer.width, layer.height) / 320));
  const w = Math.ceil(layer.width / step), h = Math.ceil(layer.height / step);
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const index = (layer.top + y * step) * stride + layer.left + x * step;
    mask[y * w + x] = Number(owners[index] === layer.owner);
  }
  const sizes = [], queue = new Uint32Array(mask.length);
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start]) continue;
    let count = 1;
    mask[start] = 0;
    queue[0] = start;
    for (let head = 0; head < count; head++) {
      const p = queue[head], x = p % w;
      for (const n of [x > 0 ? p - 1 : -1, x + 1 < w ? p + 1 : -1, p - w, p + w]) {
        if (n < 0 || n >= mask.length || !mask[n]) continue;
        mask[n] = 0;
        queue[count++] = n;
      }
    }
    if (count >= 2) sizes.push(count);
  }
  if (sizes.length < 3) return false;
  sizes.sort((a, b) => a - b);
  const median = sizes[Math.floor(sizes.length / 2)];
  return sizes.at(-1) <= median * 4 && sizes.filter(size => size >= median / 3).length >= sizes.length * .8;
}

// A detached pattern can move on its own. If its entire visible perimeter
// touches the same design element, keep the print as part of that surface.
// This never fills hidden pixels or joins two elements by bounding box alone.
export function groupPrintedPatterns(owners, width, height, layers) {
  const design = new Set(layers.filter(layer => layer.group === BACKGROUND_DESIGN).map(layer => layer.owner));
  if (design.size < 2) return layers;
  const hostFor = new Map();
  for (const pattern of layers) {
    if (!design.has(pattern.owner)) continue;
    let host = 0;
    scan: for (let y = pattern.top; y < pattern.top + pattern.height; y++) {
      for (let x = pattern.left; x < pattern.left + pattern.width; x++) {
        const p = y * width + x;
        if (owners[p] !== pattern.owner) continue;
        for (const neighbor of [x > 0 ? owners[p - 1] : 0, x + 1 < width ? owners[p + 1] : 0,
          y > 0 ? owners[p - width] : 0, y + 1 < height ? owners[p + width] : 0]) {
          if (neighbor === pattern.owner) continue;
          if (!design.has(neighbor) || (host && neighbor !== host)) {
            host = 0;
            break scan;
          }
          host = neighbor;
        }
      }
    }
    if (host && (pattern.name.startsWith('Halftone pattern') || hasRepeatedMarks(owners, width, pattern))) {
      hostFor.set(pattern.owner, host);
    }
  }
  if (!hostFor.size) return layers;
  for (let p = 0; p < owners.length; p++) {
    const host = hostFor.get(owners[p]);
    if (host) owners[p] = host;
  }
  return layers.filter(layer => !hostFor.has(layer.owner)).map((layer, i) => ({ ...layer, id: i + 1 }));
}
