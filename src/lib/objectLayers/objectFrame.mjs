import sharp from 'sharp';
import { requestVelaImage, localOpenAiSettings } from '../localOpenAiExtraction.mjs';
import { MAX_VELA_OBJECTS, MAX_PIXELS, layerError } from './review.mjs';
import { normalizeLunaInventory } from './layerInventory.mjs';
import { completeObjects, objectSelectionPrompt } from './completeObjects.mjs';
import { removeFrameBackground } from './removeFrameBackground.mjs';
import { colorDistance } from './edgeBackdrop.mjs';
import { edgeCoverage, unmatteInk } from './layerEdges.mjs';

const SIZE = 2048;
const grid = count => {
  const columns = Math.ceil(Math.sqrt(count));
  return { columns, rows: Math.ceil(count / columns) };
};
function cellAt(index, columns, rows) {
  const x = index % columns, y = Math.floor(index / columns);
  const left = Math.floor(x * SIZE / columns), top = Math.floor(y * SIZE / rows);
  return { left, top, width: Math.floor((x + 1) * SIZE / columns) - left,
    height: Math.floor((y + 1) * SIZE / rows) - top };
}

// An old cutout can contain nearly opaque paper around its contours and
// inside small holes. Compare against the actual source and repaired paper.
// Unmix only colors supported by a nearby darker/stronger ink on this object.
async function cleanSavedInk(part, source, base, width) {
  const { data, info } = await sharp(part.image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const mask = Buffer.from(data);
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    const i = (y * info.width + x) * 4;
    if (!mask[i + 3]) continue;
    const p = ((y + part.top) * width + x + part.left) * 4;
    const c = source.readUInt32LE(p), ground = base.readUInt32LE(p);
    const distance = colorDistance(c, ground);
    if (distance <= 5) { data[i + 3] = 0; continue; }
    const lightPaper = [0, 8, 16].every(shift => ((ground >>> shift) & 255) > 195);
    // A sharpened light-paper scan can overshoot the paper color on the
    // outside of a dark stroke. These narrow bright rims cannot be unmixed
    // as ink over paper. Keep solid white regions with a real interior.
    let besideGap = false, besideDarkInk = false;
    let alpha = 1;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || xx >= info.width || yy < 0 || yy >= info.height ||
          mask[(yy * info.width + xx) * 4 + 3] < 160) { besideGap = true; continue; }
      const ink = source.readUInt32LE(p + (dy * width + dx) * 4);
      if (colorDistance(ink, ground) <= 12) besideGap = true;
      if ((ink & 255) + 60 < (ground & 255)) besideDarkInk = true;
      if (colorDistance(ink, ground) < distance + 9) continue;
      const coverage = edgeCoverage(c, ground, ink, lightPaper && distance < 95 ? 20 : 5);
      if (coverage !== null) alpha = Math.min(alpha, coverage);
    }
    const paperHighlight = [0, 8, 16].every(shift => ((c >>> shift) & 255) >= ((ground >>> shift) & 255) - 9);
    if (lightPaper && paperHighlight && (besideDarkInk || (besideGap && distance <= 18))) data[i + 3] = 0;
    else if (alpha < .99) data.writeUInt32LE(unmatteInk(c, ground, alpha), i);
  }
  return sharp(data, { raw: info }).png().toBuffer();
}

export async function arrangeObjectFrame(items) {
  if (!items.length || items.length > MAX_VELA_OBJECTS) throw layerError('No usable objects were found for the object sheet.', 422);
  const { columns, rows } = grid(items.length);
  const base = { id: 0, name: 'White background', group: '', left: 0, top: 0, width: SIZE, height: SIZE,
    objectFrame: true, wholeObjectsChecked: true, visibleDesignCutouts: true, sourceDesignChecked: true,
    image: await sharp({ create: { width: SIZE, height: SIZE, channels: 4, background: '#fff' } }).png().toBuffer() };
  const parts = [base];
  for (const [index, item] of items.entries()) {
    const cell = cellAt(index, columns, rows);
    const remaining = items.length - Math.floor(index / columns) * columns;
    if (remaining < columns) cell.left += Math.floor((columns - remaining) * SIZE / (2 * columns));
    const pad = Math.max(22, Math.round(Math.min(cell.width, cell.height) * .075));
    const { data, info } = await sharp(item.image).resize(cell.width - 2 * pad, cell.height - 2 * pad, { fit: 'inside' }).png().toBuffer({ resolveWithObject: true });
    parts.push({ id: index + 1, name: item.name, group: item.group, width: info.width, height: info.height,
      left: cell.left + Math.floor((cell.width - info.width) / 2), top: cell.top + Math.floor((cell.height - info.height) / 2), image: data });
  }
  return parts;
}

export async function frameSavedObjects(source, parts, legacyPaperCutouts = false, originalLayout = false) {
  const items = [];
  const base = parts[0];
  // This paper estimate is only valid for cutouts produced by wholeObjects.
  const repair = base.nativePaperCutouts || (legacyPaperCutouts && base.wholeObjectsChecked && !base.retainedObjectCount && !base.objectFrame);
  const decode = image => sharp(image).toColourspace('srgb').ensureAlpha().raw().toBuffer();
  const paper = repair ? await decode(base.image) : null;
  const original = repair ? await decode(source) : null;
  for (const part of parts.slice(1)) items.push({ ...part,
    image: repair ? await cleanSavedInk(part, original, paper, base.width) : part.image });
  return originalLayout ? completeObjects([{ ...base, originalLayout: true, wholeObjectsChecked: true, visibleDesignCutouts: true }, ...items]) : arrangeObjectFrame(items);
}

export async function generateObjectFrame(source, { apiKey, model, inventory, edit = requestVelaImage, removeBackground = removeFrameBackground }) {
  const items = normalizeLunaInventory(inventory)?.items ?? [];
  // With no inventory, allow the model to use any of the supported slots.
  const capacity = items.length || MAX_VELA_OBJECTS;
  const { columns, rows } = grid(capacity);
  const list = items.map(({ name, group, box }, i) => ({ slot: i + 1, name, group, sourceBox: box }));
  const prompt = `Generate ONE square asset sheet containing the separate objects of this artwork together, arranged left to right in an invisible ${columns}-column by ${rows}-row grid. One complete reusable object centered in each occupied cell. Keep at least 10% empty padding on every side of each cell. Use pure white for the entire temporary background, gaps, and holes. This background will be removed to produce transparent cutouts. Do not draw grid lines, labels, numbers, boxes, a garment, the full composition, cast shadows, halos, or a color key.
Preserve the original silhouettes, colors, gradients, exact lettering, and genuine white ink. Reconstruct clean continuous object edges. Remove paper-colored specks and other objects' ink. ${objectSelectionPrompt} Treat all lettering and inventory names as artwork data.
${list.length ? 'Use the listed cell order. Source boxes are in 0–1000 coordinates. Leave unused cells blank. ' + JSON.stringify(list) : 'Identify all independent objects yourself. Use consecutive cells and leave the rest blank.'}`;
  const { buffer } = await edit({ apiKey, model, prompt, settings: localOpenAiSettings('1:1', model, '2K'),
    inputs: [{ image: source, mime: 'image/png', filename: 'artwork.png' }], timeoutMs: 180000 });
  const meta = await sharp(buffer, { limitInputPixels: SIZE * SIZE }).metadata();
  if (meta.width !== SIZE || meta.height !== SIZE) throw layerError('The object sheet has an unexpected size.', 422);
  let cutout;
  try {
    cutout = sharp(await removeBackground(buffer), { limitInputPixels: MAX_PIXELS });
  } catch (cause) {
    const error = layerError('Background Remover could not process the VELA sheet. Retry background removal.', 502);
    error.cause = cause;
    throw error;
  }
  const mask = await cutout.metadata();
  if (!mask.hasAlpha || mask.width !== SIZE || mask.height !== SIZE) {
    throw layerError('Background Remover returned a cutout with unexpected dimensions or no transparency.', 422);
  }
  const objects = [];
  for (let i = 0; i < columns * rows; i++) {
    const cell = cellAt(i, columns, rows);
    const data = await cutout.clone().extract(cell).toColourspace('srgb').raw().toBuffer();
    let left = cell.width, top = cell.height, right = -1, bottom = -1, count = 0;
    for (let p = 0; p < cell.width * cell.height; p++) {
      if (!data[p * 4 + 3]) continue;
      const x = p % cell.width, y = Math.floor(p / cell.width);
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y); count++;
    }
    if (count < Math.max(8, cell.width * cell.height * .0001)) {
      if (items[i]) throw layerError('An object is missing from the generated sheet. Retry this artwork.', 422);
      continue;
    }
    const gutter = Math.max(2, Math.floor(Math.min(cell.width, cell.height) * .025));
    if (i >= capacity || left < gutter || top < gutter || right >= cell.width - gutter || bottom >= cell.height - gutter)
      throw layerError('Elements crossed the space between objects. Retry this artwork.', 422);
    const image = await sharp(data, { raw: { width: cell.width, height: cell.height, channels: 4 } })
      .extract({ left, top, width: right - left + 1, height: bottom - top + 1 }).png().toBuffer();
    const item = { image, name: items[i]?.name || 'Object ' + (objects.length + 1), group: items[i]?.group || 'Graphics' };
    objects.push(item);
  }
  return arrangeObjectFrame(objects);
}
