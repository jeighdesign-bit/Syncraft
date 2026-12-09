import sharp from 'sharp';
import { BACKGROUND_DESIGN, MAX_VELA_OBJECTS } from './review.mjs';
import { MAX_LAYER_PIXELS } from './sheetOutput.mjs';
import { composeNativeGround } from './photoshop.mjs';

export const objectSelectionPrompt = `Choose the complete, recognizable objects a designer would select to move independently. Keep each logo, badge, seal or illustration intact with its lettering, fills, outlines, shading and internal decoration, even when parts are disconnected. Keep each standalone text block together with its punctuation and effects. Preserve light ink and solid badge faces. Inspect the background as carefully as the foreground. Each visually distinct border, wave, corner ornament, patterned panel or other recognizable background graphic is one movable Background Design object, including graphics touching the canvas edges. Keep all stripes, gradients, halftones, outlines and effects belonging to that graphic together. Two distinct graphics remain separate even if they touch, overlap or share a palette. A continuous all-over pattern can be one object. Keep neighboring fabric texture out of logo openings. Include only objects visible in this artwork, each exactly once.`;

const right = p => p.left + p.width;
const bottom = p => p.top + p.height;
const area = p => p.width * p.height;
const overlaps = (a, b) => a.left < right(b) && right(a) > b.left && a.top < bottom(b) && bottom(a) > b.top;
const blank = (width, height) => sharp({ create: { width, height, channels: 4, background: '#00000000' } }).png().toBuffer();

// Flood the outside of the mark. Mere bounding-box containment would also
// collect an independent label placed beside the open arms of a motif.
async function enclosure(part) {
  const { data, info } = await sharp(part.image).ensureAlpha().extractChannel('alpha')
    .resize({ width: 160, height: 160, fit: 'inside', withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const queue = new Int32Array(data.length);
  let end = 0;
  function visit(p) {
    if (data[p] >= 32) return;
    data[p] = 255; queue[end++] = p;
  }
  for (let x = 0; x < width; x++) { visit(x); visit((height - 1) * width + x); }
  for (let y = 0; y < height; y++) { visit(y * width); visit(y * width + width - 1); }
  for (let i = 0; i < end; i++) {
    const p = queue[i];
    if (p % width) visit(p - 1);
    if (p % width < width - 1) visit(p + 1);
    if (p >= width) visit(p - width);
    if (p + width < data.length) visit(p + width);
  }
  return (x, y) => data[Math.floor((y - part.top) * height / part.height) * width +
    Math.floor((x - part.left) * width / part.width)] < 32;
}

async function enclosesInk(parent, child, cache) {
  if (child.left < parent.left || child.top < parent.top || right(child) > right(parent) ||
      bottom(child) > bottom(parent) || area(child) >= area(parent) * .98) return false;
  // A small logo can itself be a distinct badge. Only absorb a logo-labelled
  // fill when its box closely tracks the surrounding logo outline.
  if (child.group === 'Logos' && (parent.group !== 'Logos' ||
      child.width < parent.width * .85 || child.height < parent.height * .85)) return false;
  if (!cache.has(parent)) cache.set(parent, await enclosure(parent));
  const inside = cache.get(parent);
  const { data, info } = await sharp(child.image).ensureAlpha().extractChannel('alpha')
    .resize({ width: 48, height: 48, fit: 'inside', withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true });
  let count = 0, enclosed = 0;
  for (let p = 0; p < data.length; p++) if (data[p] >= 96) {
    count++;
    if (inside(child.left + (p % info.width + .5) * child.width / info.width,
      child.top + (Math.floor(p / info.width) + .5) * child.height / info.height)) enclosed++;
  }
  return count > 0 && enclosed >= count * .94;
}

function neighboringGlyphs(a, b) {
  if (a.group !== b.group || !['Text', 'Team names', 'Numbers'].includes(a.group)) return false;
  const height = Math.min(a.height, b.height);
  const gap = Math.max(a.left, b.left) - Math.min(right(a), right(b));
  return a.width <= a.height * 1.1 && b.width <= b.height * 1.1 &&
    Math.max(a.height, b.height) <= height * 1.3 && Math.abs(bottom(a) - bottom(b)) <= height * .15 &&
    gap >= -height * .1 && gap <= height * .32;
}

// Compare visible ink along a shared contour. Two ornaments at different
// positions may have identical colors or even intersecting bounding boxes.
async function neighboringTrim(a, b, canvas, masks) {
  const scale = Math.min(1, 320 / Math.max(canvas.width, canvas.height));
  const gap = Math.max(2, Math.ceil(.012 * Math.min(canvas.width, canvas.height) * scale));
  const overlapX = Math.min(right(a), right(b)) - Math.max(a.left, b.left);
  const overlapY = Math.min(bottom(a), bottom(b)) - Math.max(a.top, b.top);
  if (Math.min(overlapX, overlapY) * scale < -gap ||
      Math.max(overlapX, overlapY) * scale < 5 * gap) return false;
  for (const p of [a, b]) if (!masks.has(p)) {
    const w = Math.max(1, Math.round(p.width * scale)), h = Math.max(1, Math.round(p.height * scale));
    const alpha = await sharp(p.image).ensureAlpha().extractChannel('alpha').resize(w, h, { fit: 'fill' }).raw().toBuffer();
    const expanded = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (alpha[y * w + x] >= 48) {
      for (let yy = Math.max(0, y - gap); yy <= Math.min(h - 1, y + gap); yy++) {
        expanded.fill(1, yy * w + Math.max(0, x - gap), yy * w + Math.min(w, x + gap + 1));
      }
    }
    masks.set(p, { alpha, expanded, w, h, x: Math.round(p.left * scale), y: Math.round(p.top * scale) });
  }
  function follows(from, to) {
    let total = 0, near = 0;
    for (let i = 0; i < from.alpha.length; i++) if (from.alpha[i] >= 48) {
      const x = from.x + i % from.w - to.x, y = from.y + Math.floor(i / from.w) - to.y;
      total++;
      if (x < -gap || y < -gap || x >= to.w + gap || y >= to.h + gap) continue;
      if (to.expanded[Math.min(to.h - 1, Math.max(0, y)) * to.w + Math.min(to.w - 1, Math.max(0, x))]) near++;
    }
    return total >= 8 && near >= .75 * total;
  }
  return follows(masks.get(a), masks.get(b)) || follows(masks.get(b), masks.get(a));
}

async function combine(members, parent, remainingPixels) {
  const left = Math.min(...members.map(p => p.left)), top = Math.min(...members.map(p => p.top));
  const width = Math.max(...members.map(right)) - left, height = Math.max(...members.map(bottom)) - top;
  if (width * height > remainingPixels) return null;
  const image = await composeNativeGround([{ image: await blank(width, height) },
    ...members.map(p => ({ ...p, left: p.left - left, top: p.top - top }))]);
  return { id: parent.id, group: parent.group, name: parent.name, left, top, width, height, image };
}

async function printedField(image) {
  const { data, info } = await sharp(image).resize({ width: 96, height: 96, fit: 'inside' })
    .toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  // Ignore single-pixel noise, near-solid paper and predominantly empty ground.
  const bins = new Map();
  for (let i = 0; i < data.length; i += 4) if (data[i + 3] >= 224) {
    const bin = ((data[i] >> 5) << 6) | ((data[i + 1] >> 5) << 3) | (data[i + 2] >> 5);
    bins.set(bin, (bins.get(bin) || 0) + 1);
  }
  const total = info.width * info.height;
  return [...bins.values()].reduce((a, b) => a + b, 0) > total * .75 &&
    [...bins.values()].filter(n => n > total * .035).length >= 2;
}

export async function completeObjects([base, ...objects]) {
  if (base.completeObjects) return [base, ...objects];
  const cache = new Map(), parents = new Map();
  const emblems = objects.filter(p => p.group === 'Logos' || p.group === 'Graphics');
  for (const child of objects) {
    if (child.group === BACKGROUND_DESIGN) continue;
    const matches = [];
    for (const parent of emblems) if (await enclosesInk(parent, child, cache)) matches.push(parent);
    if (matches.length === 1) parents.set(child, matches[0]);
  }
  const root = p => parents.has(p) ? root(parents.get(p)) : p;
  const free = objects.filter(p => !parents.has(p));
  const masks = new Map();
  for (const [i, a] of free.entries()) for (const b of free.slice(i + 1)) {
    if (root(a) === root(b)) continue;
    if (neighboringGlyphs(a, b) || (!base.backgroundObjectsChecked && a.group === BACKGROUND_DESIGN && b.group === BACKGROUND_DESIGN &&
        await neighboringTrim(a, b, base, masks))) parents.set(root(b), root(a));
  }
  const groups = new Map();
  for (const p of objects) {
    const parent = root(p);
    if (!groups.has(parent)) groups.set(parent, []);
    groups.get(parent).push(p);
  }
  let allocated = area(base) + objects.reduce((sum, p) => sum + area(p), 0);
  const replacements = new Map();
  for (const [parent, members] of groups) {
    if (members.length < 2) continue;
    const first = objects.indexOf(members[0]);
    // Replacing members at the first member's stack position must not move
    // an intervening overlapping object in front of any member.
    if (members.some(p => objects.slice(first + 1, objects.indexOf(p)).some(other => !members.includes(other) && overlaps(p, other)))) continue;
    const previous = members.reduce((sum, p) => sum + area(p), 0);
    const merged = await combine(members, parent, MAX_LAYER_PIXELS - allocated + previous);
    if (merged) {
      for (const member of members) replacements.set(member, null);
      replacements.set(members[0], merged);
      allocated += area(merged) - previous;
    }
  }
  const parts = [];
  for (const p of objects.map(p => replacements.has(p) ? replacements.get(p) : p).filter(Boolean)) {
    // Keep one Photoshop folder for a role when joining it crosses no visible object.
    const last = parts.findLastIndex(other => other.group === p.group);
    if (last >= 0 && parts.slice(last + 1).every(other => !overlaps(p, other))) parts.splice(last + 1, 0, p);
    else parts.push(p);
  }
  // Older local recoveries explicitly named the primitives they cut from
  // the field. Restore the full print, including ink still on its substrate.
  const technical = objects.filter(p => p.group === BACKGROUND_DESIGN && /^(Accent sweep|Halftone pattern)\b/.test(p.name));
  const edgePieces = technical.filter(p => p.left <= 1 || p.top <= 1 || right(p) >= base.width - 1 || bottom(p) >= base.height - 1);
  const printedTrim = edgePieces.length >= 3 && technical.some(p => p.name.startsWith('Halftone pattern')) &&
    technical.some(p => p.name.startsWith('Accent sweep'));
  const integratedIds = new Set(printedTrim ? edgePieces.flatMap(p => [p.id, root(p).id]) : []);
  const integrated = parts.filter(p => integratedIds.has(p.id));
  const rest = parts.filter(p => !integrated.includes(p));
  const baseObject = { ...base, completeObjects: true, sourceDesignChecked: true, wholeObjectsChecked: true };
  if (base.backgroundObjectsChecked || rest.length >= MAX_VELA_OBJECTS || allocated + area(base) - integrated.reduce((s, p) => s + area(p), 0) > MAX_LAYER_PIXELS ||
      (!integrated.length && !(await printedField(base.image)))) return [baseObject, ...parts];
  const image = integrated.length ? await composeNativeGround([base, ...integrated]) : base.image;
  const design = { id: integrated[0]?.id ?? Math.max(0, ...objects.map(p => p.id)) + 1, group: BACKGROUND_DESIGN,
    name: 'Background artwork', left: 0, top: 0, width: base.width, height: base.height, image };
  delete baseObject.detailImage;
  return [{ ...baseObject, name: 'Canvas', image: await blank(base.width, base.height) }, design, ...rest];
}
