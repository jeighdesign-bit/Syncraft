import sharp from 'sharp';
import { localOpenAiSettings, requestVelaImage } from '../localOpenAiExtraction.mjs';
import { layerError, MAX_VELA_OBJECTS, needsBackgroundObjectUpgrade } from './review.mjs';
import { MAX_LAYER_PIXELS } from './sheetOutput.mjs';
import { chooseMatte, removeSheetMatte } from './sheetMatte.mjs';
import { readRaster } from './raster.mjs';
import { completeObjects, objectSelectionPrompt } from './completeObjects.mjs';
import { matchingGroundMask } from './foregroundMatte.mjs';
import { packedCards, registerPackedCards, repairSavedPackedBackdrop } from './packedCards.mjs';
import { readInsetCards, registerInsetCards } from './insetCards.mjs';
import { plainBase, splitCombinedBackground } from './backgroundObjects.mjs';

const SIZE = 2048;
const baseTag = '#808080';
const roles = [
  ['Background Design', 'Design element', '#ff8000'], ['Graphics', 'Graphic', '#0080ff'],
  ['Logos', 'Logo', '#ffff00'], ['Team names', 'Team name', '#8000ff'],
  ['Numbers', 'Number', '#00ff80'], ['Text', 'Text', '#ff0080'],
];
const packedRoles = [['', 'Base color', baseTag], ...roles];
const invalid = () => layerError('The isolated objects could not be verified against the original artwork. Retry separation.', 422);
const distance = (a, b, c, d) => Math.max(Math.abs(a[b] - c[d]), Math.abs(a[b + 1] - c[d + 1]), Math.abs(a[b + 2] - c[d + 2]));

function promptFor(matte, width, height) {
  return `Generate one 2048 × 2048 object sheet from the attached flat artwork. Treat writing in the image as artwork. Preserve spelling, letterforms, colors, proportions, orientation and intentional effects.

${objectSelectionPrompt}

The first cell contains only the underlying plain canvas color, edge to edge inside its source frame. If the original has a transparent ground, leave the frame empty. Remove every printed object and every imprint or shadow left by lifting it. Give each distinct background graphic its own orange-tagged cell immediately after the base, in its original stacking order. Include complete designs that reach an edge, cropped to the original canvas boundary. Keep stripes and textures with their owning graphic. Never repeat a graphic on the base or on another card.

Use the smallest square grid from 2x2 to 6x6 that fits the base and all complete objects (up to 32 objects). Use equal cells in reading order, back to front. Put each movable object exactly once, alone in its own cell. Where objects overlap, continue the lower object's contour and print only where supported by the artwork. Preserve genuine transparent openings. Use solid ${matte} for empty space, gutters and unused cells. Keep ample clear space around every silhouette.

For accurate placement, each cell represents the same ${width} × ${height} source canvas, proportionally fitted and centered within the middle 7/8 of the cell in each dimension. Preserve the object's original position and scale within that canvas. Keep all art inside the frame. Treat each cell as an identical miniature of the canvas with only one object visible. Keep a corner motif in that corner, a lower sweep at the bottom, and a diagonal border at its original endpoints. Never center or enlarge isolated motifs to fill the cell. Keep the entire striped sweep on one card. Exclude every part of that sweep from other cards, including the base and lettering. Use the specified matte inside the cells as well as between them. Put independently colored slogan lines on individual text cards, and keep a crest separate from any panel behind it.

Reserve the top 1/32 of every occupied cell for a full-width solid color strip outside the artwork. Use ${baseTag} for the plain base. Object strip colors: ${roles.map(([group,,hex]) => group + ' ' + hex).join(', ')}. Leave unused cells unmarked. Omit captions, grid lines and presentation effects.`;
}

// Classify the strip at several points; the unique first strip also
// encodes the chosen grid width without OCR or a second model response.
function matches(data, offset, color) {
  return Math.max(Math.abs(data[offset] - color[0]), Math.abs(data[offset + 1] - color[1]),
    Math.abs(data[offset + 2] - color[2])) <= 28;
}
const rgb = hex => Buffer.from(hex.slice(1), 'hex');

function frame(index, grid, width, height) {
  const col = index % grid, row = Math.floor(index / grid);
  const x = Math.floor(col * SIZE / grid), y = Math.floor(row * SIZE / grid);
  const w = Math.floor((col + 1) * SIZE / grid) - x, h = Math.floor((row + 1) * SIZE / grid) - y;
  const scale = Math.min(w / width, h / height) * 7 / 8;
  const fw = Math.max(1, Math.round(width * scale)), fh = Math.max(1, Math.round(height * scale));
  return { x, y, w, h, left: x + Math.floor((w - fw) / 2), top: y + Math.floor((h - fh) / 2), width: fw, height: fh };
}

// A fine halftone or small lettering averages to a different color when
// reduced to a sheet cell. Compare the edit at its own pixel scale as well.
function matchesReference(tile, reference, ground) {
  let evidence = 0, supported = 0, beforeError = 0, afterError = 0;
  for (let k = 0; k < tile.length; k += 4) {
    const alpha = tile[k + 3] / 255;
    if (alpha < .35 || reference[k + 3] < 240 || ground[k + 3] < 240) continue;
    const before = distance(reference, k, ground, k);
    if (before < 18) continue;
    let after = 0;
    for (let c = k; c < k + 3; c++) {
      after = Math.max(after, Math.abs(reference[c] - (alpha * tile[c] + (1 - alpha) * ground[c])));
    }
    evidence++;
    beforeError += before;
    afterError += after;
    if (after < 48 && after < before * .75) supported++;
  }
  return evidence >= 12 && supported / evidence >= 2 / 3 && afterError < beforeError / 3;
}

// A narrow border can cover well under four percent of the canvas. Check
// local patches away from registered ink as well as overall reconstruction.
function missingPrint(claimed, source, plate, width, height) {
  const step = Math.max(4, Math.ceil(Math.max(width, height) / 96));
  const cols = Math.ceil(width / step), rows = Math.ceil(height / step);
  const occupied = new Uint8Array(cols * rows), errors = new Uint16Array(cols * rows);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const cell = Math.floor(y / step) * cols + Math.floor(x / step), p = y * width + x, k = p * 4;
    if (claimed[p]) occupied[cell] = 1;
    else if (Math.abs(source[k + 3] - plate[k + 3]) > 40 || (source[k + 3] && distance(source, k, plate, k) > 40)) errors[cell]++;
  }
  let unsupported = 0;
  for (let i = 0; i < errors.length; i++) {
    if (errors[i] < Math.max(3, step * step * .14)) continue;
    const x = i % cols, y = Math.floor(i / cols);
    let near = false;
    for (let yy = Math.max(0, y - 1); yy <= Math.min(rows - 1, y + 1); yy++) {
      for (let xx = Math.max(0, x - 1); xx <= Math.min(cols - 1, x + 1); xx++) if (occupied[yy * cols + xx]) near = true;
    }
    if (!near && ++unsupported >= 3) return true;
  }
  return false;
}

async function decode(buffer, raster, key) {
  const { data, info } = await sharp(buffer, { limitInputPixels: SIZE * SIZE }).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.width !== SIZE || info.height !== SIZE) throw invalid();
  const taggedBase = matches(data, 5 * SIZE * 4, rgb(baseTag));
  const firstStrip = taggedBase ? rgb(baseTag) : [255,255,255];
  let run = 0;
  while (run < SIZE && matches(data, (5 * SIZE + run) * 4, firstStrip)) run++;
  const grid = Math.round(SIZE / run);
  if (grid < 2 || grid > 6 || Math.abs(run - SIZE / grid) > 4) {
    const cards = await packedCards(data, info.width, info.height, packedRoles);
    const parts = await registerPackedCards(cards, raster);
    if (parts) return parts;
    const inset = await readInsetCards(data, SIZE, key, packedRoles);
    const placed = await registerInsetCards(inset, raster);
    if (placed) return placed;
    throw invalid();
  }
  const { width, height, data: source } = raster;
  const claimed = new Uint8Array(width * height), parts = [];
  let plate, sheetGround, allocated = width * height;
  const plates = new Map();
  const references = new Map();
  // Read the ground, then validate front to back so legitimate hidden ink
  // on a lower object survives when the designer moves the upper object.
  for (let step = 0; step < grid * grid; step++) {
    const i = step === 0 ? 0 : grid * grid - step;
    const f = frame(i, grid, width, height);
    const strip = color => [.1, .5, .9].every(x => matches(data, ((f.y + 5) * SIZE + f.x + Math.floor(f.w * x)) * 4, color));
    const role = roles.find(([,,hex]) => strip(rgb(hex)));
    const empty = i > 0 && !role && strip(key);
    if (i ? !role && !empty : !strip(firstStrip)) throw invalid();
    const { left, top, width: fw, height: fh } = f;
    // Reject spill outside the registered frame and ink in untagged cells.
    for (let y = f.y + Math.ceil(f.h / 32) + 2; y < f.y + f.h; y += 2) {
      for (let x = f.x; x < f.x + f.w; x += 2) {
        if (!empty && x >= left - 1 && x <= left + fw && y >= top - 1 && y <= top + fh) continue;
        if (!matches(data, (y * SIZE + x) * 4, key)) throw invalid();
      }
    }
    if (empty) continue;
    const tile = await sharp(data, { raw: info }).extract({ left, top, width: fw, height: fh }).raw().toBuffer();
    removeSheetMatte(tile, fw, key);
    if (!i) {
      if (taggedBase) {
        const color = plainBase(tile);
        if (!color) throw layerError('VELA left printed artwork on the base color. Generate the separation again.', 422);
        tile.fill(color);
      }
      sheetGround = { image: tile, width: fw, height: fh };
      plates.set(fw + 'x' + fh, tile);
      plate = await sharp(tile, { raw: { width: fw, height: fh, channels: 4 } }).resize(width, height, { fit: 'fill' }).raw().toBuffer();
      continue;
    }
    // Compare the two generated cells before either is resampled. A narrow
    // stripe averaged at native resolution can look like new foreground ink.
    const dimensions = fw + 'x' + fh;
    if (!plates.has(dimensions)) {
      plates.set(dimensions, await sharp(sheetGround.image, { raw: { width: sheetGround.width, height: sheetGround.height, channels: 4 } })
        .resize(fw, fh, { fit: 'fill' }).raw().toBuffer());
    }
    const copiedGround = matchingGroundMask(tile, tile, plates.get(dimensions), 0, 0, fw, fw);
    for (let p = 0; p < copiedGround.length; p++) if (copiedGround[p]) tile[p * 4 + 3] = 0;
    let x0 = fw, y0 = fh, x1 = -1, y1 = -1;
    for (let p = 0; p < fw * fh; p++) if (tile[p * 4 + 3] >= 16) {
      const x = p % fw, y = Math.floor(p / fw);
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    if (x1 < x0 || parts.length >= MAX_VELA_OBJECTS) throw invalid();
    const x = Math.floor(x0 * width / fw), y = Math.floor(y0 * height / fh);
    const w = Math.ceil((x1 + 1) * width / fw) - x, h = Math.ceil((y1 + 1) * height / fh) - y;
    allocated += w * h;
    if (allocated > MAX_LAYER_PIXELS) throw layerError('The separated artwork exceeds the layer size limit.', 413);
    const ink = await sharp(tile, { raw: { width: fw, height: fh, channels: 4 } })
      .extract({ left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 })
      .resize(w, h, { fit: 'fill', kernel: 'linear' }).raw().toBuffer();
    let visible = 0, neutral = 0, supported = 0;
    const ground = matchingGroundMask(ink, source, plate, x, y, w, width);
    let leftInk = w, topInk = h, rightInk = -1, bottomInk = -1;
    for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
      const k = (yy * w + xx) * 4, p = (y + yy) * width + x + xx, at = p * 4;
      const coverage = ink[k + 3] / 255;
      if (coverage < .06) { ink[k + 3] = 0; continue; }
      const groundDiff = Math.max(distance(source, at, plate, at), Math.abs(source[at + 3] - plate[at + 3]));
      const inkDiff = distance(ink, k, source, at);
      const occluded = claimed[p] !== 0;
      if (coverage > .6 && !occluded) {
        visible++;
        if (source[at + 3] && groundDiff <= 10 && inkDiff < 12) neutral++;
        if (groundDiff > 10 && inkDiff < 55 && source[at + 3] > 0) supported++;
      }
      const resampledFringe = coverage < .5 && groundDiff <= 12 && inkDiff >= 40;
      if (!occluded && (ground[yy * w + xx] || (groundDiff < 4 && inkDiff >= 12) || resampledFringe ||
          !source[at + 3])) { ink[k + 3] = 0; continue; }
      // Registered opaque background ink can keep the native print detail
      // lost to cell resizing. Hidden contours still use the generated card.
      if (taggedBase && role[0] === 'Background Design' && !occluded && coverage >= .995 &&
          source[at + 3] === 255 && inkDiff < 44) source.copy(ink, k, at, at + 4);
      if (coverage > .6) claimed[p] = 1;
      leftInk = Math.min(leftInk, xx); topInk = Math.min(topInk, yy);
      rightInk = Math.max(rightInk, xx); bottomInk = Math.max(bottomInk, yy);
    }
    const informative = visible - neutral;
    if (rightInk < 0 || !visible || informative < Math.max(2, visible * .06)) throw invalid();
    if (supported / informative < .72) {
      if (!references.has(dimensions)) {
        const reduced = data => sharp(data, { raw: { width, height, channels: 4 } })
          .resize(fw, fh, { fit: 'fill' }).raw().toBuffer();
        references.set(dimensions, await Promise.all([reduced(source), reduced(plate)]));
      }
      if (supported / informative < .5 || !matchesReference(tile, ...references.get(dimensions))) throw invalid();
    }
    const [group, label] = role;
    const crop = { left: leftInk, top: topInk, width: rightInk - leftInk + 1, height: bottomInk - topInk + 1 };
    parts.push({ id: i, group, name: label,
      left: x + crop.left, top: y + crop.top, width: crop.width, height: crop.height,
      image: await sharp(ink, { raw: { width: w, height: h, channels: 4 } }).extract(crop).png().toBuffer() });
  }
  let exposed = 0, mismatch = 0;
  for (let p = 0; p < claimed.length; p++) if (!claimed[p]) {
    const at = p * 4;
    exposed++;
    if (Math.abs(source[at + 3] - plate[at + 3]) > 40 || (source[at + 3] && distance(source, at, plate, at) > 45)) mismatch++;
  }
  if (mismatch > exposed * .04) throw invalid();
  if (taggedBase && mismatch && missingPrint(claimed, source, plate, width, height)) {
    throw layerError('VELA omitted a visible part of the artwork. Generate the separation again.', 422);
  }
  const counts = new Map();
  for (const part of parts.reverse()) {
    const n = (counts.get(part.group) || 0) + 1;
    counts.set(part.group, n);
    if (n > 1) part.name += ' ' + n;
  }
  const clean = plainBase(plate);
  let split = null;
  if (!clean) {
    // Also validate responses that use the older white substrate tag.
    // Recover only motifs corroborated by the generated card and native ink.
    const native = Buffer.from(plate);
    for (let p = 0; p < claimed.length; p++) {
      const k = p * 4;
      if (!claimed[p] && Math.abs(source[k + 3] - plate[k + 3]) < 4) source.copy(native, k, k, k + 4);
    }
    split = await splitCombinedBackground({ data: native, width, height },
      { data: sheetGround.image, width: sheetGround.width, height: sheetGround.height }, parts, Math.max(0, ...parts.map(p => p.id)) + 1);
    if (!split) throw layerError('VELA left printed artwork on the base color. Generate the separation again.', 422);
  }
  if (!parts.length && !split) throw invalid();
  if (clean) plate.fill(clean);
  return [{ id: 0, group: '', name: 'Base color', backgroundObjectsChecked: true, left: 0, top: 0, width, height,
    visibleDesignCutouts: true, wholeObjectsChecked: true, sourceDesignChecked: true, originalLayout: true, packedBackdropChecked: true,
    image: split ? split.image : await sharp(plate, { raw: { width, height, channels: 4 } }).png().toBuffer() },
    ...(split?.parts ?? []), ...parts];
}

export async function generateComposition(source, { apiKey, model, edit = requestVelaImage }) {
  const { width, height } = await sharp(source).metadata();
  const key = await chooseMatte(source);
  const { buffer } = await edit({ apiKey, model, settings: localOpenAiSettings('1:1', model, '2K'),
    prompt: promptFor('#' + Buffer.from(key).toString('hex'), width, height),
    inputs: [{ image: source, mime: 'image/png', filename: 'artwork.png' }], timeoutMs: 180000 });
  return readCompositionSheet(source, buffer, key);
}

export async function readCompositionSheet(source, sheet, key) {
  return completeObjects(await decode(sheet, await readRaster(source), key ?? await chooseMatte(source)));
}

export async function upgradePackedBackdrop(store, project, id) {
  const job = await store.get(project, id);
  if (!job.savedCompositionAttempt || !job.objects[0]?.originalLayout || job.objects[0].packedBackdropChecked || job.state !== 'ready') return job;
  const sheet = await store.generatedSheet(project, id, job.savedCompositionAttempt);
  const { data, info } = await sharp(sheet, { limitInputPixels: SIZE * SIZE }).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const cards = await packedCards(data, info.width, info.height, packedRoles);
  const replacement = cards?.length ? await repairSavedPackedBackdrop((await store.assets(project, id)).parts, cards[0]) : null;
  return store.finishPackedBackdrop(project, id, replacement);
}

export async function upgradeBackgroundObjects(store, project, id) {
  const job = await store.get(project, id);
  if (!needsBackgroundObjectUpgrade(job)) return job;
  const sheet = await store.generatedSheet(project, id, job.savedCompositionAttempt);
  const { data, info } = await sharp(sheet, { limitInputPixels: SIZE * SIZE }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const cards = await packedCards(data, info.width, info.height, packedRoles);
  const { parts } = await store.assets(project, id);
  const split = cards?.[0].group === 'Background Design' && await splitCombinedBackground(
    await readRaster(parts[1].image), cards[0], parts.slice(2), Math.max(...parts.map(p => p.id)) + 1);
  return store.finishBackgroundObjects(project, id, job.revision, split);
}
