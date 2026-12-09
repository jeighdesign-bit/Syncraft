import sharp from 'sharp';
import { restorePrintedInteriors, cleanRecoveredEdges } from './foregroundMatte.mjs';
import { BACKGROUND_DESIGN, MAX_PIXELS, MAX_VELA_OBJECTS, hasFragmentedDesign } from './review.mjs';
import { MAX_LAYER_PIXELS } from './sheetOutput.mjs';
import { colorDistance } from './edgeBackdrop.mjs';
import { surfaceInk } from './patternFieldInk.mjs';
import { edgeCoverage, unmatteInk } from './layerEdges.mjs';

function groundColor(colors) {
  const bins = new Map();
  for (const color of colors) {
    if (color >>> 24 !== 255) return null;
    const key = color & 0xf0f0f0;
    bins.set(key, (bins.get(key) ?? 0) + 1);
  }
  let count = 0, mode;
  for (const [key, n] of bins) if (n > count) { count = n; mode = key; }
  let r = 0, g = 0, b = 0;
  for (const c of colors) if ((c & 0xf0f0f0) === mode) {
    r += c & 255; g += c >>> 8 & 255; b += c >>> 16 & 255;
  }
  const ground = (0xff000000 | Math.round(r / count) | Math.round(g / count) << 8 | Math.round(b / count) << 16) >>> 0;
  let clean = 0;
  for (const c of colors) if (colorDistance(c, ground) <= 8) clean++;
  return clean >= colors.length * .44 ? ground : null;
}

// Grow from source ink into narrow gaps for discovery. The grown outline is
// never used as artwork; output alpha is taken from the native source.
function spread(labels, width, limit) {
  const queue = new Int32Array(labels.length);
  let end = 0, head = 0;
  for (let p = 0; p < labels.length; p++) if (labels[p]) queue[end++] = p;
  for (let step = 0; step < limit && head < end; step++) {
    const until = end;
    while (head < until) {
      const p = queue[head++], x = p % width;
      for (const n of [x ? p - 1 : -1, x + 1 < width ? p + 1 : -1, p - width, p + width]) {
        if (n < 0 || n >= labels.length || labels[n]) continue;
        labels[n] = labels[p]; queue[end++] = n;
      }
    }
  }
  return labels;
}

function regions(mask, width, gap, minArea) {
  const connected = spread(mask.slice(), width, gap);
  const queue = new Int32Array(mask.length), result = [];
  for (let start = 0; start < mask.length; start++) {
    if (!connected[start]) continue;
    const ink = [];
    let end = 1; queue[0] = start; connected[start] = 0;
    let left = width, right = -1, top = mask.length, bottom = -1;
    for (let i = 0; i < end; i++) {
      const p = queue[i], x = p % width, y = Math.floor(p / width);
      if (mask[p]) {
        ink.push(p); left = Math.min(left, x); right = Math.max(right, x);
        top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
      for (const n of [x ? p - 1 : -1, x + 1 < width ? p + 1 : -1, p - width, p + width]) {
        if (n < 0 || n >= mask.length || !connected[n]) continue;
        connected[n] = 0; queue[end++] = n;
      }
    }
    if (ink.length >= minArea) result.push({ ink, left, right, top, bottom });
  }
  return result;
}

function positionName(region, w, h) {
  if (region.top < 3 && region.bottom < h * .6) {
    if (region.right < w * .51) return 'Upper left border';
    if (region.left > w * .49) return 'Upper right border';
    return 'Upper border';
  }
  if (region.bottom >= h - 3 && region.top > h * .35) return 'Lower border';
  if (region.right < w * .5) return 'Left ornament';
  if (region.left > w * .5) return 'Right ornament';
  return 'Ornament';
}

function identifyObjects(colors, w, h, ground, parts) {
  const labels = new Uint8Array(colors.length), objects = [];
  const base = parts[0], gap = Math.max(1, Math.round(Math.min(w, h) / 180));
  const contrast = Uint8Array.from(colors, c => colorDistance(c, ground));
  // Keep a trusted crest or text block together, including disconnected ink.
  // Use complete islands inside the box. A corner of the box can clip a
  // nearby border even on a perfectly isolated logo.
  const islands = regions(contrast.map(d => Number(d >= 10)), w, gap, 2);
  for (const part of parts.slice(1).filter(p => p.group !== BACKGROUND_DESIGN)) {
    const x0 = Math.max(0, Math.floor(part.left * w / base.width) - gap);
    const x1 = Math.min(w - 1, Math.ceil((part.left + part.width) * w / base.width) + gap);
    const y0 = Math.max(0, Math.floor(part.top * h / base.height) - gap);
    const y1 = Math.min(h - 1, Math.ceil((part.top + part.height) * h / base.height) + gap);
    const id = objects.push({ id: part.id, name: part.name, group: part.group });
    let count = 0;
    for (const island of islands) {
      if (island.left < x0 || island.right > x1 || island.top < y0 || island.bottom > y1) continue;
      for (const p of island.ink) {
        if (labels[p]) return null;
        labels[p] = id; count++;
      }
    }
    if (count < 12) return null;
  }
  let nextId = Math.max(...parts.map(p => p.id)) + 1;
  const names = new Map();
  function add(region) {
    const name = positionName(region, w, h), suffix = (names.get(name) || 0) + 1;
    names.set(name, suffix);
    const id = objects.push({ id: nextId++, group: BACKGROUND_DESIGN, name: suffix === 1 ? name : name + ' ' + suffix });
    for (const p of region.ink) labels[p] = id;
  }
  // A broad, softly tinted ornament can touch a darker border. Require an
  // interior of its own; narrow antialias bands along dark ink cannot qualify.
  const soft = contrast.map((d, p) => Number(!labels[p] && d > 14 && d < 65));
  const cores = soft.map((v, p) => Number(v && p % w && p % w < w - 1 &&
    soft[p - 1] && soft[p + 1] && soft[p - w] && soft[p + w]));
  for (const region of regions(cores, w, gap, colors.length * .007)) {
    if (region.ink.length < (region.right - region.left + 1) * (region.bottom - region.top + 1) * .12) continue;
    add(region);
  }
  const nearby = spread(labels.slice(), w, gap + 2);
  for (let p = 0; p < labels.length; p++) if (!labels[p] && soft[p] && nearby[p]) labels[p] = nearby[p];
  const structural = contrast.map((d, p) => Number(!labels[p] && d >= 14));
  for (const region of regions(structural, w, gap, Math.max(10, colors.length * .0008))) add(region);
  if (objects.length > MAX_VELA_OBJECTS || objects.filter(o => o.group === BACKGROUND_DESIGN).length < 2) return null;
  const guide = spread(labels, w, gap + 3);
  // Don't replace a usable sheet with one that strands isolated source marks.
  for (let p = 0; p < guide.length; p++) if (!guide[p] && contrast[p] >= 16) return null;
  return { guide, objects };
}

const png = (data, width, height) => sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();

// Follow the local paper tone through the footprint. Filling every hole with
// the global mode leaves a visible stamp on even a very gentle gradient.
function paperField(sample, w, h, ground, tolerance = 5, excluded) {
  const tile = 12, cols = Math.ceil(w / tile), rows = Math.ceil(h / tile);
  const raw = Buffer.alloc(cols * rows * 3), known = new Uint16Array(cols * rows);
  for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) {
    const sum = [0, 0, 0], cell = cy * cols + cx;
    for (let y = cy * tile; y < Math.min(h, (cy + 1) * tile); y++) {
      for (let x = cx * tile; x < Math.min(w, (cx + 1) * tile); x++) {
        const c = sample[y * w + x];
        if (excluded?.[y * w + x] || colorDistance(c, ground) > tolerance) continue;
        for (let k = 0; k < 3; k++) sum[k] += c >>> (8 * k) & 255;
        known[cell]++;
      }
    }
    if (known[cell] < 6) { known[cell] = 0; continue; }
    for (let k = 0; k < 3; k++) raw[cell * 3 + k] = Math.round(sum[k] / known[cell]);
  }
  const queue = new Int32Array(known.length);
  let end = 0;
  for (let i = 0; i < known.length; i++) if (known[i]) queue[end++] = i;
  if (!end) return null;
  for (let head = 0; head < end; head++) {
    const p = queue[head], x = p % cols;
    for (const n of [x ? p - 1 : -1, x + 1 < cols ? p + 1 : -1, p - cols, p + cols]) {
      if (n < 0 || n >= known.length || known[n]) continue;
      raw.copy(raw, n * 3, p * 3, p * 3 + 3);
      known[n] = 1; queue[end++] = n;
    }
  }
  return sharp(raw, { raw: { width: cols, height: rows, channels: 3 } });
}

// Group lettering and illustrations after excluding ink connected to the trim.
// Doing this in the opposite order joins a nearby emblem to the garment border.
export async function recoverInsetGraphics(source, raster, tones) {
  const { data, info } = await sharp(source).resize({ width: 800, height: 800, fit: 'inside',
    withoutEnlargement: true }).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const { width, height } = raster;
  const sample = new Uint32Array(data.buffer, data.byteOffset, w * h);
  if (sample.some(c => c >>> 24 !== 255)) return null;
  for (let at = 3; at < raster.data.length; at += 4) if (raster.data[at] !== 255) return null;
  const gap = Math.max(1, Math.round(Math.min(w, h) / 150));
  for (const [r, g, b] of tones) {
    const ground = (0xff000000 | b << 16 | g << 8 | r) >>> 0;
    const mask = Uint8Array.from(sample, c => Number(colorDistance(c, ground) > 40));
    const inset = new Uint8Array(mask.length);
    for (const island of regions(mask, w, 1, Math.max(4, mask.length * .00003))) {
      if (island.left <= 1 || island.top <= 1 || island.right >= w - 2 || island.bottom >= h - 2) continue;
      for (const p of island.ink) inset[p] = 1;
    }
    const groups = regions(inset, w, gap, Math.max(20, mask.length * .0007)).filter(region => {
      const area = (region.right - region.left + 1) * (region.bottom - region.top + 1);
      return region.left > gap && region.top > gap && region.right < w - gap - 1 && region.bottom < h - gap - 1 &&
        region.ink.length >= area * .14 && area <= mask.length * .28;
    });
    if (!groups.length || groups.length > MAX_VELA_OBJECTS) continue;
    // Foreign ink seeds prevent antialiased border pixels travelling with a mark.
    const owners = mask.map(v => v ? 255 : 0);
    for (const [i, group] of groups.entries()) for (const p of group.ink) owners[p] = i + 1;
    const guide = spread(owners, w, 2);
    const field = paperField(sample, w, h, ground, 27, guide);
    if (!field) continue;
    const paper = await field.resize(width, height, { fit: 'fill', kernel: 'linear' }).ensureAlpha().raw().toBuffer();
    const base = Buffer.from(raster.data), parts = [];
    const neighbors = [-4, 4, -width * 4, width * 4];
    let allocated = width * height;
    for (const [i, group] of groups.entries()) {
      const left = Math.max(0, Math.floor((group.left - 2) * width / w));
      const top = Math.max(0, Math.floor((group.top - 2) * height / h));
      const rw = Math.min(width, Math.ceil((group.right + 3) * width / w)) - left;
      const rh = Math.min(height, Math.ceil((group.bottom + 3) * height / h)) - top;
      if (allocated + rw * rh > MAX_LAYER_PIXELS) continue;
      // A smooth local surround is required; texture and mixed fields cannot
      // be repaired reliably by interpolation. Check the actual outer edge.
      let near = 0, checked = 0;
      for (const p of group.ink) {
        for (const offset of [-3, 3, -3 * w, 3 * w]) {
          const q = p + offset;
          if (q < 0 || q >= sample.length || guide[q] === i + 1) continue;
          checked++;
          if (colorDistance(sample[q], ground) <= 27) near++;
        }
      }
      if (!checked || near / checked < .85) continue;
      const ink = Buffer.alloc(rw * rh * 4);
      const foreign = new Uint8Array(rw * rh);
      let inkPixels = 0;
      for (let y = top; y < top + rh; y++) for (let x = left; x < left + rw; x++) {
        const cell = Math.floor((y + .5) * h / height) * w + Math.floor((x + .5) * w / width);
        if (guide[cell] !== i + 1) {
          if (guide[cell]) foreign[(y - top) * rw + x - left] = 1;
          continue;
        }
        const at = (y * width + x) * 4, color = raster.data.readUInt32LE(at), under = paper.readUInt32LE(at);
        const delta = colorDistance(color, under);
        if (delta <= 5) continue;
        let pixel = delta > 35 ? color : surfaceInk(color, under);
        if (x > 1 && x + 2 < width && y > 1 && y + 2 < height) {
          if (neighbors.some(offset => colorDistance(raster.data.readUInt32LE(at + offset), under) < 30)) {
            let coverage = 1;
            for (const offset of neighbors) {
              const candidate = raster.data.readUInt32LE(at + 2 * offset);
              coverage = Math.min(coverage, edgeCoverage(color, under, candidate) ?? 1);
            }
            if (coverage < 1) pixel = unmatteInk(color, under, coverage);
          }
        }
        ink.writeUInt32LE(pixel, ((y - top) * rw + x - left) * 4);
        base.writeUInt32LE(under, at);
        inkPixels++;
      }
      if (!inkPixels) continue;
      restorePrintedInteriors(ink, raster.data, paper, base, left, top, rw, width, foreign);
      cleanRecoveredEdges(ink, raster.data, paper, base, left, top, rw, width);
      allocated += rw * rh;
      const id = parts.length + 1;
      parts.push({ id, name: 'Graphic ' + id, group: 'Graphics', left, top, width: rw, height: rh, image: await png(ink, rw, rh) });
    }
    if (parts.length) return [{ id: 0, name: 'Base artwork', group: '', left: 0, top: 0, width, height,
      sourceRecovered: true, sourceDesignChecked: true, visibleDesignCutouts: true, image: await png(base, width, height) }, ...parts];
  }
  return null;
}

export async function recoverWholeObjects(source, parts) {
  if (!hasFragmentedDesign(parts)) return null;
  const raster = sharp(source, { limitInputPixels: MAX_PIXELS }).toColourspace('srgb').ensureAlpha();
  const { data, info } = await raster.clone().resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true,
    kernel: 'nearest' }).raw().toBuffer({ resolveWithObject: true });
  const sample = new Uint32Array(data.buffer, data.byteOffset, data.length / 4);
  const ground = groundColor(sample);
  if (ground === null) return null;
  const found = identifyObjects(sample, info.width, info.height, ground, parts);
  if (!found) return null;
  const { data: original, info: native } = await raster.raw().toBuffer({ resolveWithObject: true });
  const { width, height } = native;
  if (width !== parts[0].width || height !== parts[0].height) return null;
  const field = paperField(sample, info.width, info.height, ground);
  if (!field) return null;
  const paper = await field.resize(width, height, { fit: 'fill', kernel: 'linear' }).ensureAlpha().raw().toBuffer();
  const pixels = new Uint32Array(original.buffer, original.byteOffset, width * height);
  const boxes = found.objects.map(object => ({ ...object, left: width, top: height, right: -1, bottom: -1 }));
  const owners = new Uint8Array(pixels.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = y * width + x;
    if (pixels[p] >>> 24 !== 255) return null;
    const d = colorDistance(pixels[p], paper.readUInt32LE(p * 4));
    if (d <= 3) continue;
    const id = found.guide[Math.floor((y + .5) * info.height / height) * info.width + Math.floor((x + .5) * info.width / width)];
    if (!id) { if (d > 20) return null; continue; }
    owners[p] = id;
    const box = boxes[id - 1];
    box.left = Math.min(box.left, x); box.right = Math.max(box.right, x);
    box.top = Math.min(box.top, y); box.bottom = Math.max(box.bottom, y);
  }
  let allocated = pixels.length;
  for (const box of boxes) {
    box.width = box.right - box.left + 1; box.height = box.bottom - box.top + 1;
    if (box.width <= 0 || box.height <= 0) return null;
    allocated += box.width * box.height;
  }
  if (allocated > MAX_LAYER_PIXELS) return null;
  const base = Buffer.from(original), output = [];
  for (const [index, { right, bottom, ...box }] of boxes.entries()) {
    const ink = Buffer.alloc(box.width * box.height * 4);
    for (let y = box.top; y <= bottom; y++) for (let x = box.left; x <= right; x++) {
      const p = y * width + x;
      if (owners[p] !== index + 1) continue;
      const color = pixels[p];
      const under = paper.readUInt32LE(p * 4);
      const edge = (x && !owners[p - 1]) || (x + 1 < width && !owners[p + 1]) ||
        (y && !owners[p - width]) || (y + 1 < height && !owners[p + width]);
      ink.writeUInt32LE(edge ? surfaceInk(color, under) : color, ((y - box.top) * box.width + x - box.left) * 4);
      base.writeUInt32LE(under, p * 4);
    }
    output.push({ ...box, image: await png(ink, box.width, box.height) });
  }
  return [{ id: 0, name: 'Base artwork', group: '', left: 0, top: 0, width, height,
    nativePaperCutouts: true, wholeObjectsChecked: true, visibleDesignCutouts: true, sourceDesignChecked: true, image: await png(base, width, height) },
    ...output.filter(o => o.group === BACKGROUND_DESIGN), ...output.filter(o => o.group !== BACKGROUND_DESIGN)];
}
