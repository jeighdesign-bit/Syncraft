import sharp from 'sharp';

// Work in a bounded analysis image. Only confidently flat, limited-palette
// artwork enters this path. Masks always cut pixels from the original raster.
function dominantPalette(data) {
  const bins = new Uint32Array(4096);
  for (let p = 0; p < data.length; p += 4) {
    if (data[p + 3] >= 240) bins[(data[p] >> 4) * 256 + (data[p + 1] >> 4) * 16 + (data[p + 2] >> 4)]++;
  }
  const sorted = [...bins.keys()].filter(i => bins[i]).sort((a, b) => bins[b] - bins[a]);
  const palette = [];
  for (const i of sorted) {
    const rgb = [(i >> 8) * 16 + 8, ((i >> 4) & 15) * 16 + 8, (i & 15) * 16 + 8];
    if (bins[i] < data.length / 4 * .002) break;
    if (palette.every(c => Math.hypot(...c.map((v, k) => v - rgb[k])) > 76)) palette.push(rgb);
    if (palette.length === 8) break;
  }
  return palette;
}

function classify(data, palette) {
  const labels = new Uint8Array(data.length / 4);
  let matched = 0, opaque = 0;
  for (let i = 0; i < labels.length; i++) {
    const p = i * 4;
    if (data[p + 3] < 128) continue;
    opaque++;
    let best = Infinity;
    for (let k = 0; k < palette.length; k++) {
      const c = palette[k];
      const d = (c[0] - data[p]) ** 2 + (c[1] - data[p + 1]) ** 2 + (c[2] - data[p + 2]) ** 2;
      if (d < best) { best = d; labels[i] = k; }
    }
    if (best < 40 ** 2) matched++;
  }
  return matched > opaque * .84 ? labels : null;
}

export function components(labels, width, height) {
  const map = new Uint32Array(labels.length), queue = new Uint32Array(labels.length);
  const regions = [];
  for (let start = 0; start < labels.length; start++) {
    const color = labels[start];
    if (!color || map[start]) continue;
    if (regions.length === 16000) return null;
    const id = regions.length + 1;
    let left = width, right = 0, top = height, bottom = 0, tail = 1;
    map[start] = id;
    queue[0] = start;
    for (let head = 0; head < tail; head++) {
      const i = queue[head], x = i % width, y = Math.floor(i / width);
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const n = i + dy * width + dx;
        if (x + dx >= 0 && x + dx < width && y + dy >= 0 && y + dy < height && labels[n] === color && !map[n]) {
          queue[tail++] = n; map[n] = id;
        }
      }
    }
    regions.push({ id, color, area: tail, left, right, top, bottom,
      w: right - left + 1, h: bottom - top + 1,
      edge: !left || !top || right === width - 1 || bottom === height - 1 });
  }
  return { map, regions };
}

async function analyzeFlatArtwork(source) {
  const { data, info: { width, height } } = await sharp(source)
    .resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const palette = dominantPalette(data);
  if (palette.length < 2) return null;
  const labels = classify(data, palette);
  const parts = labels && components(labels, width, height);
  return parts && { width, height, data, palette, ...parts };
}

function connectedSets(items, connected) {
  const sets = [];
  for (const item of items) {
    const group = [item];
    for (let i = sets.length - 1; i >= 0; i--) {
      if (sets[i].some(other => connected(item, other))) group.push(...sets.splice(i, 1)[0]);
    }
    sets.push(group);
  }
  return sets;
}

function sharedBounds(a, b) {
  const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return w * h > .15 * Math.min(a.w * a.h, b.w * b.h);
}

// A line mesh encloses multiple substantial holes. Ignore single-pixel noise.
function countHoles(region, map, width) {
  const { left, top, w, h, id } = region, size = w * h;
  const seen = new Uint8Array(size), queue = new Int32Array(size);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    seen[y * w + x] = map[(top + y) * width + left + x] === id ? 1 : 0;
  }
  let holes = 0;
  for (let i = 0; i < size; i++) {
    if (seen[i]) continue;
    let tail = 1, outer = false;
    queue[0] = i; seen[i] = 1;
    for (let j = 0; j < tail; j++) {
      const p = queue[j], x = p % w;
      outer ||= !x || x === w - 1 || p < w || p >= size - w;
      const ns = [p - w, p + w];
      if (x) ns.push(p - 1);
      if (x < w - 1) ns.push(p + 1);
      for (const n of ns) if (n >= 0 && n < size && !seen[n]) { seen[n] = 1; queue[tail++] = n; }
    }
    if (!outer && tail > Math.max(8, size / 6000)) holes++;
  }
  return holes;
}

function halftoneFields(regions, short, used) {
  const spots = regions.filter(r => r.w >= 3 && r.h >= 3 && r.w < short * .032 && r.h < short * .032 &&
    r.w / r.h > .55 && r.w / r.h < 1.8 && r.area >= r.w * r.h * .49);
  if (spots.length > 1400) return [];
  const radius = short * .055;
  const fields = connectedSets(spots, (a, b) => Math.abs(a.left - b.left) < radius && Math.abs(a.top - b.top) < radius);
  return fields.filter(f => f.length >= 12).sort((a,b) => b.length - a.length).map(field =>
    regions.filter(r => !used.has(r.id) && r.w < short * .032 && r.h < short * .032 &&
      field.some(dot => Math.abs(dot.left - r.left) < radius * .65 && Math.abs(dot.top - r.top) < radius * .65)));
}

function findGroups({ regions, map, width, height }) {
  const short = Math.min(width, height), area = width * height;
  const large = regions.filter(r => r.area > area * .002);
  if (!large.length || large.length > 80) return [];
  const groups = [], used = new Set();
  function take(name, group, parts, silhouette = false) {
    for (const part of parts) used.add(part.id);
    groups.push({ name, group, parts, silhouette });
  }
  for (const r of large) {
    if (r.area < r.w * r.h * .35 && countHoles(r, map, width) >= 4) take('Grid linework', 'Patterns', [r]);
  }
  // Interior markings of a multicolour motif often nest inside the same
  // silhouette. Keep its dark interior together with the brighter marks.
  const interior = large.filter(r => !used.has(r.id) && !r.edge && r.w < short * .54 && r.h < short * .54 && r.w / r.h > .35 && r.w / r.h < 3);
  for (const parts of connectedSets(interior, sharedBounds)) {
    if (parts.length >= 3 && new Set(parts.map(r => r.color)).size >= 2) take('Graphic motif', 'Graphics', parts, true);
  }

  for (const field of halftoneFields(regions, short, used).slice(0,4)) take('Halftone pattern', 'Patterns', field);
  const bands = large.filter(r => !used.has(r.id));
  // Break broad sweeps at genuine vertical gaps so adjoining gradient regions
  // and parallel stripes travel together.
  const runs = connectedSets(bands, (a, b) =>
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.h, b.h) * .32);
  for (const parts of runs) take('Graphic bands', 'Patterns', parts);
  return groups;
}

// A local supplement to registered VELA masks. Only border sweeps and repeated
// dot fields have enough geometric evidence to infer a background role here.
export async function flatDecorations(source) {
  const analysis = await analyzeFlatArtwork(source);
  if (!analysis) return null;
  const { width, height, data, palette, regions, map } = analysis;
  const dots = halftoneFields(regions, Math.min(width, height), new Set()).map(parts => ({ name: 'Halftone pattern', parts }));
  const motifs = [];
  const large = regions.filter(r => r.area > width * height * .0008);
  if (large.length > 80) return null;
  // Across a real gradient the palette labels change but adjacent source
  // pixels stay close. Across two sharply outlined ribbons their ink jumps.
  const gradientEdges = new Map(), largeIds = new Set(large.map(r => r.id));
  function noteBoundary(a, b) {
    const first = map[a], second = map[b];
    if (first === second || !largeIds.has(first) || !largeIds.has(second)) return;
    const i = a * 4, j = b * 4;
    if (Math.max(Math.abs(data[i] - data[j]), Math.abs(data[i+1] - data[j+1]), Math.abs(data[i+2] - data[j+2])) > 8) return;
    const key = Math.min(first, second) * 65536 + Math.max(first, second);
    gradientEdges.set(key, (gradientEdges.get(key) || 0) + 1);
  }
  for (let p = 0; p < map.length; p++) {
    if (p % width) noteBoundary(p, p - 1);
    if (p >= width) noteBoundary(p, p - width);
  }
  const sweeps = connectedSets(large, (a,b) => (gradientEdges.get(Math.min(a.id,b.id) * 65536 + Math.max(a.id,b.id)) || 0) > 10);
  for (const parts of sweeps) {
    const left = Math.min(...parts.map(r => r.left)), right = Math.max(...parts.map(r => r.right));
    const top = Math.min(...parts.map(r => r.top)), bottom = Math.max(...parts.map(r => r.bottom));
    const w = right - left + 1, h = bottom - top + 1;
    const area = parts.reduce((sum, r) => sum + r.area, 0), occupancy = area / (w * h);
    const sides = Number(left === 0) + Number(top === 0) + Number(right === width - 1) + Number(bottom === height - 1);
    const span = Math.max(w / width, h / height);
    if (span < .24 || occupancy < .028 || area > width * height * .4) continue;
    // Restrict interior suggestions to long diagonal runs. A stray word or
    // sponsor label is much wider than it is tall and stays with the art.
    if (!sides && (span < .25 || w / h < .3 || w / h > 3 || occupancy > .28)) continue;
    if (sides < 2 && occupancy > .55) continue;
    motifs.push({ name: 'Accent sweep', parts });
  }
  motifs.push(...dots);
  if (!motifs.length) return null;
  const byRegion = new Uint16Array(regions.length + 1);
  for (const [index, motif] of motifs.entries()) {
    for (const part of motif.parts) byRegion[part.id] = index + 1;
  }
  return { width, height, baseColor: palette[0], motifs, labels: Uint16Array.from(map, id => byRegion[id]) };
}

export async function flatPatternMasks(source) {
  const analysis = await analyzeFlatArtwork(source);
  if (!analysis) return [];
  const { width, height, map } = analysis;
  const groups = findGroups(analysis);
  if (!groups.length || groups.length > 12) return [];
  const names = new Map(), masks = [];
  // Emit the compact motifs last so that the artwork inside their silhouette
  // stays on top of any intersecting pattern.
  for (const { name, group, parts, silhouette } of groups.sort((a,b) => Number(a.silhouette) - Number(b.silhouette))) {
    const left = Math.min(...parts.map(r => r.left)), top = Math.min(...parts.map(r => r.top));
    const w = Math.max(...parts.map(r => r.right)) - left + 1, h = Math.max(...parts.map(r => r.bottom)) - top + 1;
    const mask = Buffer.alloc(w * h), ids = new Set(parts.map(r => r.id));
    const first = new Int32Array(w).fill(h), last = new Int32Array(w).fill(-1);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!ids.has(map[(top + y) * width + left + x])) continue;
      mask[y * w + x] = 255; first[x] = Math.min(first[x], y); last[x] = y;
    }
    if (silhouette) for (let y = 0; y < h; y++) {
      const row = mask.subarray(y * w, (y + 1) * w);
      for (let x = row.indexOf(255), end = row.lastIndexOf(255); x >= 0 && x <= end; x++) {
        if (first[x] <= y && y <= last[x]) row[x] = 255;
      }
    }
    const count = (names.get(name) || 0) + 1;
    names.set(name, count);
    masks.push({ name: name + (count > 1 ? ' ' + count : ''), group, left: left / width, top: top / height,
      right: (left + w) / width, bottom: (top + h) / height,
      mask: await sharp(mask, { raw: { width: w, height: h, channels: 1 } }).png().toBuffer() });
  }
  return masks;
}
