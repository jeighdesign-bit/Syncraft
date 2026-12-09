import sharp from 'sharp';
import { MAX_LAYER_PIXELS } from './sheetOutput.mjs';
import { unmatteInk } from './layerEdges.mjs';
import { colorDistance } from './edgeBackdrop.mjs';
import { cleanRecoveredEdges, restorePrintedInteriors } from './foregroundMatte.mjs';
import { composeNativeGround } from './photoshop.mjs';
import { cleanPackedBackdrop } from './packedBackdrop.mjs';
import { BACKGROUND_DESIGN } from './review.mjs';
import { plainBase, splitCombinedBackground } from './backgroundObjects.mjs';

const difference = (a, i, b) => Math.max(Math.abs(a[i] - b[0]), Math.abs(a[i + 1] - b[1]), Math.abs(a[i + 2] - b[2]));
const raw = ({ data, width, height }) => sharp(data, { raw: { width, height, channels: 4 } });

// A packed sheet has separated opaque cards on transparent gutters. Sample
// horizontal bands and measure their actual positions, including their inset.
export async function packedCards(data, width, height, roles) {
  const bands = [];
  const colors = roles.map(([group, name, hex]) => ({ group, name, rgb: Buffer.from(hex.slice(1), 'hex') }));
  const minSpan = width / 10;
  for (let y = 0; y < height; y += 4) {
    let start = 0, active;
    for (let x = 0; x <= width; x += 4) {
      const k = (y * width + x) * 4;
      const color = x < width && data[k + 3] >= 210 ? colors.find(c => difference(data, k, c.rgb) < 32) : undefined;
      if (color === active) continue;
      if (active && x - start >= minSpan) {
        const band = bands.findLast(b => b.role === active && b.bottom === y - 4 && Math.abs(b.left - start) < 14 && Math.abs(b.right - x) < 14);
        if (band) band.bottom = y;
        else bands.push({ left: start, right: x, top: y, bottom: y, role: active });
      }
      active = color; start = x;
    }
  }
  const strips = bands.filter(b => b.bottom - b.top >= 8 && b.bottom - b.top < (b.right - b.left) / 5 &&
    (b.role.group || (b.top >= 4 && [.08, .25, .5, .75, .92].filter(f =>
      data[(Math.max(0, b.top - 12) * width + b.left + Math.floor(f * (b.right - b.left))) * 4 + 3] < 100).length >= 4)));
  if (!strips.length || strips.length > 33) return null;
  strips.sort((a, b) => Math.abs(a.top - b.top) < 8 ? a.left - b.left : a.top - b.top);
  const cards = [];
  for (const b of strips) {
    const w = b.right - b.left;
    let bottom = b.bottom + 4;
    function samples(y, check) {
      return [.08, .25, .5, .75, .92].filter(f => check((y * width + b.left + Math.floor(f * w)) * 4)).length;
    }
    if (b.top < 4 || samples(Math.max(0, b.top - 12), k => data[k + 3] < 100) < 4) return null;
    while (bottom < height && samples(bottom, k => data[k + 3] >= 150) >= 3) bottom++;
    const pad = Math.max(4, Math.round(w * .018));
    const top = b.bottom + 4 + pad, left = b.left + pad, right = b.right - pad;
    if (bottom - top < w * .22 || bottom - top > w * 1.8) return null;
    const box = { left, top, width: right - left, height: bottom - pad - top };
    const image = await raw({ data, width, height }).extract(box).raw().toBuffer();
    cards.push({ ...box, data: image, group: b.role.group, name: b.role.name });
  }
  return cards;
}

function dominantColor(raster) {
  const bins = new Map();
  for (let i = 0; i < raster.data.length; i += 16) {
    const d = raster.data;
    if (d[i + 3] < 210) continue;
    const key = (d[i] >> 5) * 64 + (d[i + 1] >> 5) * 8 + (d[i + 2] >> 5);
    const v = bins.get(key) ?? [0, 0, 0, 0];
    for (let c = 0; c < 3; c++) v[c] += d[i + c];
    v[3]++; bins.set(key, v);
  }
  const winner = [...bins.values()].sort((a, b) => b[3] - a[3])[0];
  if (winner && winner[3] > raster.width * raster.height * .045) return winner.slice(0, 3).map(v => Math.round(v / winner[3]));
}

// Remove the card's exterior paper. Enclosed white lettering and emblem
// faces are foreground, including those lying inside dark outlines.
function inkOnCard(card, tone) {
  const { width: w, height: h, data } = card, n = w * h;
  const paper = dominantColor(card);
  if (!paper || difference(paper, 0, tone) < 48) return null;
  const queue = new Int32Array(n), outside = new Uint8Array(n);
  let end = 0;
  function visit(p) {
    if (outside[p] || (data[p * 4 + 3] > 80 && difference(data, p * 4, paper) > 32)) return;
    queue[end++] = p; outside[p] = 1;
  }
  for (let x = 0; x < w; x++) { visit(x); visit(n - w + x); }
  for (let y = 0; y < h; y++) { visit(y * w); visit((y + 1) * w - 1); }
  for (let i = 0; i < end; i++) {
    const p = queue[i], x = p % w;
    if (x) visit(p - 1); if (x + 1 < w) visit(p + 1);
    if (p >= w) visit(p - w); if (p + w < n) visit(p + w);
  }
  if (end < n * .12) return null;
  const result = Buffer.from(data);
  const face = Buffer.alloc(n);
  for (let p = 0; p < n; p++) {
    face[p] = outside[p] ? 0 : 255;
    if (outside[p] || difference(data, p * 4, tone) < 62) result[p * 4 + 3] = 0;
  }
  return { data: result, width: w, height: h, face };
}

// A reference pixel can restore a printed contour only if its hue occurs in
// the returned object or on an antialiased edge between that ink and the field.
function supportedPigment(card, tone) {
  const bins = new Map(), cache = new Map();
  for (let i = 0; i < card.data.length; i += 16) {
    if (!card.face[i / 4]) continue;
    const d = card.data, key = (d[i] >> 4) * 256 + (d[i + 1] >> 4) * 16 + (d[i + 2] >> 4);
    bins.set(key, (bins.get(key) ?? 0) + 1);
  }
  const rays = [...bins].sort((a, b) => b[1] - a[1]).slice(0, 32).map(([key]) => {
    const v = [(key >> 8) * 16 + 8, (key >> 4 & 15) * 16 + 8, (key & 15) * 16 + 8].map((c, i) => c - tone[i]);
    return { v, n: v.reduce((s, c) => s + c * c, 0) };
  });
  const topChannel = tone.indexOf(Math.max(...tone)), bottomChannel = tone.indexOf(Math.min(...tone));
  return color => {
    const r = color & 255, g = color >>> 8 & 255, b = color >>> 16 & 255;
    // A generated card can vary from the original in the brightness of a
    // gold gradient or the shade of white ink. Use this rejection only for
    // more saturated variants of the background itself (e.g. cloth stripes).
    const rgb = [r, g, b];
    if (tone[topChannel] - tone[bottomChannel] < 30 ||
      rgb[topChannel] - rgb[bottomChannel] < tone[topChannel] - tone[bottomChannel] + 12) return true;
    const key = (r >> 3) * 1024 + (g >> 3) * 32 + (b >> 3);
    if (cache.has(key)) return cache.get(key);
    const delta = [r - tone[0], g - tone[1], b - tone[2]];
    const ok = rays.some(({ v, n }) => {
      const coverage = Math.max(0, Math.min(1, (delta[0] * v[0] + delta[1] * v[1] + delta[2] * v[2]) / (n || 1)));
      return delta.every((c, i) => Math.abs(c - v[i] * coverage) < 22);
    });
    cache.set(key, ok); return ok;
  };
}

function bounds(points, width) {
  let left = width, top = Infinity, right = -1, bottom = -1;
  for (const p of points) {
    const x = p % width, y = Math.floor(p / width);
    left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

function sourceRegions(raster, tone) {
  const { width: w, height: h, data } = raster, n = w * h;
  const ink = new Uint8Array(n), queue = new Int32Array(n), regions = [];
  for (let p = 0; p < n; p++) ink[p] = data[p * 4 + 3] >= 150 && difference(data, p * 4, tone) >= 64;
  for (let p = 0; p < n; p++) {
    if (!ink[p]) continue;
    let end = 1; queue[0] = p; ink[p] = 0;
    for (let i = 0; i < end; i++) {
      const q = queue[i], x = q % w, y = Math.floor(q / w);
      for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) {
        for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
          const k = yy * w + xx;
          if (ink[k]) { ink[k] = 0; queue[end++] = k; }
        }
      }
    }
    if (end < 2) continue;
    const points = queue.slice(0, end), box = bounds(points, w);
    const edge = box.left < 2 || box.top < 2 || box.left + box.width >= w - 1 || box.top + box.height >= h - 1;
    regions.push({ ...box, edge, points });
    if (regions.length > 12000) return [];
  }
  return regions;
}

// Compare area-averaged ink coverage and hue. The integral images let each
// candidate use the same descriptor independent of its scale on the artwork.
function integrals({ data, width, height }, tone) {
  const stride = width + 1, channels = Array.from({ length: 3 }, () => new Float32Array(stride * (height + 1)));
  for (let y = 0; y < height; y++) {
    let ink = 0, warm = 0, light = 0;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4, k = (y + 1) * stride + x + 1;
      const contrast = tone ? Math.max(0, Math.min(1, (difference(data, i, tone) - 32) / 112)) : 1;
      const a = data[i + 3] / 255 * contrast;
      ink += a;
      warm += a * (data[i] - data[i + 2]) / 255;
      const brightness = tone ? data[i + 1] - data[i + 2] : (data[i] + data[i + 1] + data[i + 2]) / 3;
      light += a * brightness / 255;
      channels[0][k] = channels[0][k - stride] + ink;
      channels[1][k] = channels[1][k - stride] + warm;
      channels[2][k] = channels[2][k - stride] + light;
    }
  }
  return { channels, stride, width, height };
}

function descriptor(table, box, cols, rows) {
  const values = [];
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const l = box.left + Math.floor(x * box.width / cols), r = box.left + Math.max(Math.floor(x * box.width / cols) + 1, Math.floor((x + 1) * box.width / cols));
    const t = box.top + Math.floor(y * box.height / rows), b = box.top + Math.max(Math.floor(y * box.height / rows) + 1, Math.floor((y + 1) * box.height / rows));
    const area = (b - t) * (r - l), s = table.stride;
    values.push(table.channels.map(c => (c[b * s + r] - c[b * s + l] - c[t * s + r] + c[t * s + l]) / area));
  }
  return values;
}

function matchCard(card, tone, reference, used, ink = inkOnCard(card, tone), fullBleed = false) {
  if (!ink) return null;
  const points = [];
  for (let p = 0; p < ink.width * ink.height; p++) if (ink.data[p * 4 + 3] > 128) points.push(p);
  if (points.length < 24) return null;
  const box = bounds(points, ink.width), aspect = box.width / box.height;
  const cols = 14, rows = Math.max(3, Math.min(12, Math.round(17 / aspect)));
  const target = descriptor(integrals(ink, tone), box, cols, rows);
  const { width: W, height: H, stride, channels: [coverage, warm, light] } = reference;
  let edges = [false, false, false, false];
  if (fullBleed) {
    const sides = [0, 0, 0, 0];
    const alpha = (x, y) => ink.data[(y * ink.width + x) * 4 + 3] >= 160;
    for (let x = box.left; x < box.left + box.width; x++) {
      sides[1] += alpha(x, box.top + 1);
      sides[3] += alpha(x, box.top + box.height - 2);
    }
    for (let y = box.top; y < box.top + box.height; y++) {
      sides[0] += alpha(box.left + 1, y);
      sides[2] += alpha(box.left + box.width - 2, y);
    }
    const [l, t, r, b] = sides.map((n, i) => n > .28 * (i % 2 ? box.width : box.height));
    if ((l || r) && (t || b) && !(l && t && r && b)) edges = [l, t, r, b];
    if (!edges.some(Boolean)) return null;
  }
  let best = null;
  function scan(w, h, region, stepX, stepY) {
    if (w < 6 || h < 4 || w > W || h > H) return;
    const kernel = target.map(([alpha, red, green], i) => {
      const x = i % cols, y = Math.floor(i / cols), l = Math.floor(x * w / cols), t = Math.floor(y * h / rows);
      const r = Math.max(l + 1, Math.floor((x + 1) * w / cols)), b = Math.max(t + 1, Math.floor((y + 1) * h / rows));
      return [t * stride + l, t * stride + r, b * stride + l, b * stride + r, 1 / ((b - t) * (r - l)), alpha, red, green];
    });
    const [l, t, r, b] = edges;
    const x0 = Math.max(r ? W - w - 2 : 0, region.left), y0 = Math.max(b ? H - h - 2 : 0, region.top);
    const x1 = Math.min(l ? 2 : W - w, region.right), y1 = Math.min(t ? 2 : H - h, region.bottom);
    for (let y = y0; y <= y1; y += t || b ? 1 : stepY) for (let x = x0; x <= x1; x += l || r ? 1 : stepX) {
      if (used.some(b => {
        const overlap = Math.max(0, Math.min(x + w, b.left + b.width) - Math.max(x, b.left)) *
          Math.max(0, Math.min(y + h, b.top + b.height) - Math.max(y, b.top));
        return overlap > .52 * Math.min(w * h, b.width * b.height);
      })) continue;
      const base = y * stride + x;
      let err = 0, norm = 0;
      for (const k of kernel) {
        const a = base + k[0], b = base + k[1], c = base + k[2], d = base + k[3], inv = k[4];
        const fg = (coverage[a] - coverage[b] - coverage[c] + coverage[d]) * inv;
        const r = (warm[a] - warm[b] - warm[c] + warm[d]) * inv, g = (light[a] - light[b] - light[c] + light[d]) * inv;
        err += (fg - k[5]) ** 2 + .8 * (r - k[6]) ** 2 + .5 * (g - k[7]) ** 2;
        norm += fg * fg + k[5] * k[5] + .8 * (r * r + k[6] * k[6]) + .5 * (g * g + k[7] * k[7]);
      }
      const score = 1 - err / Math.max(.01, norm);
      if (!best || score > best.score) best = { left: x, top: y, width: w, height: h, score };
    }
  }
  const all = { left: 0, top: 0, right: W, bottom: H };
  if (card.group === BACKGROUND_DESIGN) {
    for (const stretch of [.72, 1, 1.32]) {
      const h = Math.round(W / aspect * stretch), w = Math.round(H * aspect / stretch);
      scan(W, h, all, 1, 1);
      scan(w, H, all, 1, 1);
    }
  }
  for (let w = Math.max(12, W * .08); w <= W; w *= 1.22) for (const stretch of [.72, 1, 1.32]) {
    const h = Math.round(w / aspect * stretch);
    scan(Math.round(w), h, all, Math.max(2, Math.round(w / 10)), Math.max(1, Math.round(h / 8)));
  }
  if (!best) return null;
  for (const delta of [.18, .08]) {
    const anchor = best;
    for (const sx of [1 - delta, 1, 1 + delta]) for (const sy of [1 - delta, 1, 1 + delta]) {
      const dx = Math.max(2, Math.ceil(anchor.width * delta)), dy = Math.max(2, Math.ceil(anchor.height * delta));
      scan(Math.round(anchor.width * sx), Math.round(anchor.height * sy), { left: anchor.left - dx, top: anchor.top - dy, right: anchor.left + dx, bottom: anchor.top + dy },
        Math.max(1, Math.round(dx / 5)), Math.max(1, Math.round(dy / 5)));
    }
  }
  return { ...best, ink, box };
}

export function locatePackedCutouts(cards, raster, tone) {
  const reference = integrals(raster, tone);
  return cards.map(card => {
    // Prefer actual canvas edges for cropped print panels. Compare against
    // an unconstrained result when the shapes' straight sides are internal.
    const pinned = matchCard(card, tone, reference, [], card, true);
    const free = matchCard(card, tone, reference, [], card);
    return pinned && pinned.score >= .8 && pinned.score + .085 >= (free?.score ?? 0) ? pinned : free;
  });
}

// The generated clean card can be a resized redraw. Keep the exposed print at
// native resolution. Remove old ink only around verified card locations on a
// background whose color is supported by both the clean card and the source.
async function cleanField(source, tone, anchors, substrate) {
  const { data, width, height } = source;
  const plate = Buffer.from(data), claimed = new Uint8Array(width * height), adjacent = [], joins = [];
  for (const region of sourceRegions(source, tone)) {
    const owners = anchors.filter(a => {
      if (region.edge && a.group !== BACKGROUND_DESIGN) return false;
      const margin = Math.max(3, Math.min(a.width, a.height) * .18);
      return region.left + region.width >= a.left - margin && region.top + region.height >= a.top - margin &&
        region.left <= a.left + a.width + margin && region.top <= a.top + a.height + margin;
    });
    if (!owners.length) { if (!region.edge) adjacent.push(region); continue; }
    let near = 0;
    const counts = owners.map(() => 0);
    const step = Math.max(1, Math.floor(region.points.length / 550));
    for (let j = 0; j < region.points.length; j += step) {
      const p = region.points[j], x = p % width, y = Math.floor(p / width);
      let any = false;
      for (let i = 0; i < owners.length; i++) {
        const a = owners[i], u = (x - a.left) / a.width, v = (y - a.top) / a.height;
        if (u < -.08 || u > 1.08 || v < -.14 || v > 1.14) continue;
        const xx = Math.max(0, Math.min(a.box.width - 1, Math.floor(u * a.box.width)));
        const yy = Math.max(0, Math.min(a.box.height - 1, Math.floor(v * a.box.height)));
        if (a.support[yy * a.box.width + xx] > 6) { counts[i]++; any = true; }
      }
      if (any) near++;
    }
    if (near < .55 * Math.ceil(region.points.length / step)) { if (!region.edge) adjacent.push(region); continue; }
    const owner = owners[counts.indexOf(Math.max(...counts))];
    // A continuous native mark can cross a wordmark and its attached ribbon.
    // Keep those generated cards together only if BOTH have exclusive support.
    const samples = Math.ceil(region.points.length / step);
    if (region.points.length > width * height * .002 && near - Math.max(...counts) > samples * .17) {
      for (let i = 0; i < owners.length; i++) if (owners[i] !== owner && counts[i] > samples * .2) {
        if (owners[i].group === BACKGROUND_DESIGN || owner.group === BACKGROUND_DESIGN) return null;
        joins.push([owner.id, owners[i].id]);
      }
    }
    owner.evidence += region.points.length;
    for (const p of region.points) claimed[p] = owner.id;
  }
  if (anchors.some(a => a.evidence < Math.max(10, a.width * a.height * .045))) return null;
  // Cover the native antialiased edge and its dark outline. The flood starts
  // only on contours identified through a particular returned card.
  const radius = Math.min(16, Math.max(3, Math.round(Math.min(width, height) * .012)));
  const queue = new Int32Array(claimed.length);
  function grow(limit) {
    let end = 0;
    for (let p = width + 1; p < claimed.length - width - 1; p++) if (claimed[p] &&
      (!claimed[p - 1] || !claimed[p + 1] || !claimed[p - width] || !claimed[p + width])) queue[end++] = p;
    let start = 0;
    for (let ring = 0; ring < limit; ring++) {
      const stop = end;
      while (start < stop) {
        const p = queue[start++], x = p % width;
        for (const q of [x ? p - 1 : -1, x < width - 1 ? p + 1 : -1, p - width, p + width]) {
          if (q < 0 || q >= claimed.length || claimed[q]) continue;
          claimed[q] = claimed[p]; queue[end++] = q;
        }
      }
    }
  }
  grow(radius);
  // Keep an adjacent thin flourish with the lettering it touches. Never grow
  // across a chain of mutually adjacent, initially unverified components.
  const established = Uint8Array.from(claimed);
  for (const region of adjacent) {
    const votes = new Uint32Array(anchors.length + 1);
    const thin = Math.min(region.width, region.height) <= radius * 2 && Math.max(region.width, region.height) >= 4 * Math.min(region.width, region.height);
    for (const p of region.points) {
      votes[established[p]]++;
      if (thin && !established[p]) {
        const x = p % width, y = Math.floor(p / width);
        for (const [dx, dy] of [[-radius * 2, 0], [radius * 2, 0], [0, -radius * 2], [0, radius * 2]]) {
          if (x + dx >= 0 && x + dx < width && y + dy >= 0 && y + dy < height) votes[established[p + dx + dy * width]]++;
        }
      }
    }
    const id = votes.indexOf(Math.max(...votes.subarray(1)), 1);
    if (votes[id] >= Math.max(2, region.points.length * .025)) {
      for (const p of region.points) claimed[p] = id;
    }
  }
  grow(2);
  // Normalized convolution of exposed native ground. Exclude the whole old
  // silhouette, including same-color shadow interiors, from the donor field.
  const cols = Math.max(2, Math.ceil(width / 18)), rows = Math.max(2, Math.ceil(height / 18));
  const sums = new Float64Array(cols * rows * 4), fieldGrid = Buffer.alloc(cols * rows * 4);
  for (let y = 0; y < height; y += 2) for (let x = 0; x < width; x += 2) {
    const p = y * width + x;
    if (claimed[p] || data[p * 4 + 3] < 245 || difference(data, p * 4, tone) >= 32) continue;
    const k = (Math.floor(y * rows / height) * cols + Math.floor(x * cols / width)) * 4;
    for (let c = 0; c < 3; c++) sums[k + c] += data[p * 4 + c];
    sums[k + 3]++;
  }
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const k = (y * cols + x) * 4;
    let weight = 0;
    const rgb = [0, 0, 0];
    for (let yy = Math.max(0, y - 12); yy <= Math.min(rows - 1, y + 12); yy++) {
      for (let xx = Math.max(0, x - 12); xx <= Math.min(cols - 1, x + 12); xx++) {
        const q = (yy * cols + xx) * 4, n = sums[q + 3];
        if (n < 6) continue;
        const w = Math.min(1, n / 24) / (2 + (x - xx) ** 2 + (y - yy) ** 2) ** 2;
        weight += w;
        for (let c = 0; c < 3; c++) rgb[c] += w * sums[q + c] / n;
      }
    }
    for (let c = 0; c < 3; c++) fieldGrid[k + c] = weight ? Math.round(rgb[c] / weight) : tone[c];
    fieldGrid[k + 3] = weight ? 255 : 0;
  }
  const field = await raw({ data: fieldGrid, width: cols, height: rows }).resize(width, height, { fit: 'fill', kernel: 'linear' }).raw().toBuffer();
  const boxes = anchors.map(() => ({ left: width, top: height, right: -1, bottom: -1 }));
  for (let p = 0; p < claimed.length; p++) if (claimed[p]) {
    const box = boxes[claimed[p] - 1], x = p % width, y = Math.floor(p / width);
    box.left = Math.min(box.left, x); box.right = Math.max(box.right, x);
    box.top = Math.min(box.top, y); box.bottom = Math.max(box.bottom, y);
  }
  const parts = [];
  for (const [i, a] of anchors.entries()) {
    const box = boxes[i], w = box.right - box.left + 1, h = box.bottom - box.top + 1;
    if (w < 1 || h < 1) return null;
    const ink = Buffer.alloc(w * h * 4), face = Buffer.alloc(w * h), foreign = Buffer.alloc(w * h);
    let weak = 0, selected = 0;
    for (let y = box.top; y <= box.bottom; y++) for (let x = box.left; x <= box.right; x++) {
      const p = y * width + x;
      const offset = (y - box.top) * w + x - box.left;
      if (claimed[p] !== a.id) { foreign[offset] = 1; continue; }
      selected++;
      if (substrate && a.group === BACKGROUND_DESIGN) field.writeUInt32LE(substrate.readUInt32LE(), p * 4);
      if (field[p * 4 + 3] < 8) { weak++; continue; }
      const src = data.readUInt32LE(p * 4), bg = (field.readUInt32LE(p * 4) | 0xff000000) >>> 0;
      const diff = colorDistance(src, bg);
      if (diff >= 32 && !a.accepts(src)) continue;
      plate.writeUInt32LE(bg, p * 4);
      // Keep the generated foreground wherever it agrees with the print.
      // Restore fine visible lettering/contours from the reference when the
      // packed card redraw moved them. Never paste an opaque source rectangle.
      const u = x - a.left, v = y - a.top, k = (v * a.width + u) * 4;
      const within = u >= 0 && u < a.width && v >= 0 && v < a.height;
      if (within) face[offset] = a.face[v * a.width + u];
      if (diff < 32) continue;
      const generated = u >= 0 && u < a.width && v >= 0 && v < a.height ? a.pixels.readUInt32LE(k) : 0;
      const agrees = (generated >>> 24) > 248 && colorDistance(generated, src) <= 5;
      const pixel = agrees ? (a.group === BACKGROUND_DESIGN ? src : generated)
        : unmatteInk(src, bg, Math.min(1, diff / 105));
      ink.writeUInt32LE(pixel, offset * 4);
    }
    if (weak > selected * .02) return null;
    cleanRecoveredEdges(ink, data, field, plate, box.left, box.top, w, width);
    restorePrintedInteriors(ink, data, field, plate, box.left, box.top, w, width, foreign, a.group === 'Graphics' || a.group === 'Logos' ? face : undefined);
    const image = await raw({ data: ink, width: w, height: h }).png().toBuffer();
    parts.push({ id: a.id, group: a.group, name: a.name, left: box.left, top: box.top, width: w, height: h, image });
  }
  for (const [i, b] of anchors.entries()) {
    const a = anchors[i - 1];
    if (b.group !== 'Text' || a?.group !== 'Text') continue;
    const dy = b.top - (a.top + a.height), dx = Math.abs(b.left + b.width / 2 - a.left - a.width / 2);
    if (dy >= -Math.min(a.height, b.height) * .25 && dy < Math.max(a.height, b.height) &&
      dx < Math.min(a.width, b.width) * .2 && Math.max(a.height, b.height) < 1.6 * Math.min(a.height, b.height)) joins.push([a.id, b.id]);
  }
  return { plate, parts: await joinCards(parts, joins) };
}

async function joinCards(parts, joins) {
  const family = new Map(parts.map(p => [p.id, p.id]));
  for (const [a, b] of joins) {
    const from = family.get(b), to = family.get(a);
    for (const [id, parent] of family) if (parent === from) family.set(id, to);
  }
  const result = [];
  for (const parent of new Set(family.values())) {
    const members = parts.filter(p => family.get(p.id) === parent);
    if (members.length === 1) { result.push(members[0]); continue; }
    const left = Math.min(...members.map(p => p.left)), top = Math.min(...members.map(p => p.top));
    const width = Math.max(...members.map(p => p.left + p.width)) - left, height = Math.max(...members.map(p => p.top + p.height)) - top;
    const blank = await sharp({ create: { width, height, channels: 4, background: '#00000000' } }).png().toBuffer();
    const image = await composeNativeGround([{ image: blank }, ...members.map(p => ({ ...p, left: p.left - left, top: p.top - top }))]);
    const lead = members.find(p => p.group === 'Team names' || p.group === 'Logos') ?? members[0];
    result.push({ ...lead, left, top, width, height, image });
  }
  return result;
}

export async function registerPackedCards(cards, source) {
  if (!cards?.length || (cards[0].group !== '' && cards[0].group !== BACKGROUND_DESIGN) || cards.slice(1).some(c => !c.group)) return null;
  const taggedBase = cards[0].group === '';
  const substrate = plainBase(cards[0].data);
  if (taggedBase && !substrate) return null;
  const tone = substrate ? [...substrate.subarray(0, 3)] : dominantColor(cards[0]);
  if (!tone) return null;
  const small = await raw(source).resize({ width: 256, height: 256, fit: 'inside', withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true });
  const reference = integrals({ data: small.data, ...small.info }, tone);
  const anchors = [], used = [];
  let allocated = source.width * source.height;
  for (const card of cards.slice(1)) {
    const match = matchCard(card, tone, reference, used);
    if (!match || match.score < .84) return null;
    used.push(match);
    const { ink, box } = match;
    const horizontal = source.width / reference.width, vertical = source.height / reference.height;
    const left = Math.round(match.left * horizontal), top = Math.round(match.top * vertical);
    const width = Math.round((match.left + match.width) * horizontal) - left;
    const height = Math.round((match.top + match.height) * vertical) - top;
    allocated += width * height;
    if (allocated > MAX_LAYER_PIXELS) return null;
    const crop = raw(ink).extract(box);
    const support = await crop.clone().extractChannel('alpha').blur(Math.max(1, Math.min(box.width, box.height) * .05)).raw().toBuffer();
    const face = await sharp(ink.face, { raw: { width: ink.width, height: ink.height, channels: 1 } }).extract(box)
      .resize(width, height, { fit: 'fill' }).greyscale().raw().toBuffer();
    const pixels = await crop.resize(width, height, { fit: 'fill' }).raw().toBuffer();
    anchors.push({
      id: anchors.length + 1, group: card.group, name: card.name, left, top, width, height, pixels, support, face, box,
      accepts: supportedPigment(ink, tone), evidence: 0
    });
  }
  const repaired = await cleanField(source, tone, anchors, substrate);
  if (!repaired) return null;
  await cleanPackedBackdrop({ ...source, data: repaired.plate }, cards[0],
    repaired.parts.filter(part => part.group !== BACKGROUND_DESIGN), tone);
  const native = { ...source, data: repaired.plate };
  const split = !substrate && await splitCombinedBackground(native, cards[0], repaired.parts, anchors.length + 1);
  const clean = plainBase(native.data);
  if (!split && (!clean || !repaired.parts.length)) return null;
  if (clean) native.data.fill(clean);
  const base = {
    id: 0, group: '', name: 'Base color', backgroundObjectsChecked: true, left: 0, top: 0, width: source.width, height: source.height,
    originalLayout: true, packedBackdropChecked: true, sourceDesignChecked: true, wholeObjectsChecked: true, visibleDesignCutouts: true,
    image: split ? split.image : await raw(native).png().toBuffer()
  };
  const counts = new Map();
  return [base, ...(split ? split.parts : []), ...repaired.parts.map(part => {
    const count = (counts.get(part.group) ?? 0) + 1;
    counts.set(part.group, count);
    return { ...part, name: count > 1 ? part.name + ' ' + count : part.name };
  })];
}

export async function repairSavedPackedBackdrop(parts, card) {
  if (card?.group !== BACKGROUND_DESIGN) return null;
  const base = parts[0];
  const ground = base.name === 'Canvas' ? parts.find(p => p.group === BACKGROUND_DESIGN &&
    p.name === 'Background artwork' && p.left === 0 && p.top === 0 && p.width === base.width && p.height === base.height) : base;
  const tone = dominantColor(card);
  if (!ground || !tone) return null;
  const { data, info } = await sharp(ground.image).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const foreground = parts.filter(p => p.id !== 0 && p.group !== BACKGROUND_DESIGN);
  if (!await cleanPackedBackdrop({ ...info, data }, card, foreground, tone)) return null;
  return { id: ground.id, image: await sharp(data, { raw: info }).png().toBuffer() };
}
