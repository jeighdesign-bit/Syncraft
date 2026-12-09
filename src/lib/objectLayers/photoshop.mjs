import sharp from 'sharp';
import { writePsdBuffer } from 'ag-psd';
import { BACKGROUND_DESIGN, canonicalLayerGroup, isLayerHidden, layerError, MAX_PIXELS, sheetStackRows, validateReview } from './review.mjs';
import { tintChroma, tintPixel } from './tint.mjs';
import { MAX_LAYER_PIXELS, renderSheetImage, sheetPartBounds } from './sheetOutput.mjs';
import { readOwners, readRaster } from './raster.mjs';

function boundsFor(ids, regions) {
  const boxes = ids.map(id => regions.get(id));
  const left = Math.min(...boxes.map(b => b.left)), top = Math.min(...boxes.map(b => b.top));
  const right = Math.max(...boxes.map(b => b.right)), bottom = Math.max(...boxes.map(b => b.bottom));
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function folders(layers, designGroupHidden = false) {
  const result = [];
  for (const { group, layer } of layers) {
    if (!group) { result.push(layer); continue; }
    let folder = result.at(-1);
    if (!folder?.children || folder.name !== group) {
      folder = { name: group, opened: false, blendMode: 'pass through', children: [] };
      if (designGroupHidden && group === BACKGROUND_DESIGN) folder.hidden = true;
      result.push(folder);
    }
    folder.children.push(layer);
  }
  return result;
}

function paint(composite, width, height, layer) {
  if (layer.hidden) return;
  const { left, top, imageData: { width: w, height: h, data } } = layer;
  for (let y = Math.max(0, -top); y < Math.min(h, height - top); y++) {
    for (let x = Math.max(0, -left); x < Math.min(w, width - left); x++) {
      const s = (y * w + x) * 4, d = ((top + y) * width + left + x) * 4;
      const alpha = data[s + 3];
      if (!alpha) continue;
      if (alpha === 255 || !composite[d + 3]) { composite.writeUInt32LE(data.readUInt32LE(s), d); continue; }
      const under = composite[d + 3] * (1 - alpha / 255), sum = alpha + under;
      for (let k = 0; k < 3; k++) composite[d + k] = Math.round((data[s + k] * alpha + composite[d + k] * under) / sum);
      composite[d + 3] = Math.round(sum);
    }
  }
}

// Compose native cutouts at their registered positions using the same 8-bit
// rounding as the PSD. Saved review offsets and visibility are intentionally
// applied later by the editor.
export async function composeNativeGround([base, ...design]) {
  const { data, width, height } = await readRaster(base.image);
  for (const part of design) {
    const imageData = await readRaster(part.image);
    paint(data, width, height, { left: part.left, top: part.top, imageData });
  }
  return sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

async function objectLayers({ raster, owners, objects, review, backdrop }) {
  const { width, height, data } = raster;
  const rows = validateReview(review, objects);
  const regions = new Map(objects.map(({ id }) => [id, { left: width, right: 0, top: height, bottom: 0 }]));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (!data[p * 4 + 3]) continue;
      const b = regions.get(owners[p]);
      if (!b) throw layerError('The saved layer map is inconsistent.');
      b.left = Math.min(x, b.left); b.top = Math.min(y, b.top);
      b.right = Math.max(x + 1, b.right); b.bottom = Math.max(y + 1, b.bottom);
    }
  }
  const filled = rows.filter(row => row.fill);
  if (filled.length && !backdrop) throw layerError('No visible background is available for a fill.');
  const fillRgb = filled.length ? await sharp(backdrop).resize(width, height, { fit: 'fill' }).removeAlpha().raw().toBuffer() : null;
  const boxes = rows.map(row => boundsFor(row.ids, regions));
  const allocation = boxes.reduce((sum, b, i) => sum + b.width * b.height * (rows[i].fill ? 2 : 1), 0);
  if (allocation > 50_000_000) throw layerError('The layer bounds exceed the export memory budget. Merge adjacent objects or choose a smaller source.', 413);
  const colors = [], fills = [];
  for (const [i, row] of rows.entries()) {
    const { left, top, width: w, height: h } = boxes[i];
    const ids = new Set(row.ids);
    const pixels = Buffer.alloc(w * h * 4);
    const tint = tintChroma(row.tint);
    const patch = row.fill ? Buffer.alloc(pixels.length) : null;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = (top + y) * width + left + x, o = (y * w + x) * 4;
        if (!ids.has(owners[p]) || !data[p * 4 + 3]) continue;
        pixels.writeUInt32LE(data.readUInt32LE(p * 4), o);
        if (tint) tintPixel(pixels, o, tint);
        if (patch && pixels[o + 3] === 255) {
          patch[o] = fillRgb[p * 3]; patch[o + 1] = fillRgb[p * 3 + 1];
          patch[o + 2] = fillRgb[p * 3 + 2]; patch[o + 3] = 255;
        }
      }
    }
    const layer = { name: row.name, top: top + (row.y || 0), left: left + (row.x || 0),
      hidden: !!row.hidden, imageData: { width: w, height: h, data: pixels } };
    colors.push({ group: row.group, layer });
    if (patch) fills.push({ name: 'Estimated fill - ' + row.name, top, left, imageData: { width: w, height: h, data: patch } });
  }
  return { colors, fills, rows };
}

export async function buildObjectPsd(document) {
  const { width, height, data } = document.raster;
  const { colors, fills } = await objectLayers(document);
  const composite = Buffer.alloc(data.length);
  for (const layer of fills) paint(composite, width, height, layer);
  for (const { layer } of colors) paint(composite, width, height, layer);
  return writePsdBuffer({
    width, height, imageData: { width, height, data: composite },
    children: [
      { name: 'Original artwork (reference)', hidden: true, imageData: { width, height, data } },
      ...(fills.length ? [{ name: 'Estimated background fills', children: fills }] : []),
      ...folders(colors),
    ],
  }, { generateThumbnail: false, noBackground: true, trimImageData: false });
}

async function sheetLayers({ parts, objects, review }, outputScale) {
  const rows = sheetStackRows(validateReview(review, objects));
  const regions = new Map(parts.map(p => [p.id, { ...p, right: p.left + p.width, bottom: p.top + p.height }]));
  const boxes = rows.map(row => boundsFor(row.ids, regions));
  // A singleton's decoded pixels are already its finished layer. Reuse that
  // buffer; reserve an extra decoded input only for compositing merged rows.
  const area = part => part.width * part.height;
  const storedPixels = boxes.reduce((sum, box) => sum + area(box), 0);
  const largestInput = Math.max(0, ...parts.map(area));
  const mergeScratch = Math.max(0, ...rows.filter(row => row.ids.length > 1)
    .flatMap(row => row.ids.map(id => area(regions.get(id)))));
  if (storedPixels + mergeScratch > MAX_LAYER_PIXELS + Math.min(largestInput, MAX_PIXELS)) {
    throw layerError('The combined layer bounds exceed the PSD memory budget.', 413);
  }
  const layers = [];
  for (const [i, row] of rows.entries()) {
    const box = boxes[i];
    let pixels;
    if (row.ids.length === 1) {
      pixels = await sharp(regions.get(row.ids[0]).image).ensureAlpha().raw().toBuffer();
    } else {
      pixels = Buffer.alloc(box.width * box.height * 4);
      for (const id of row.ids) {
        const part = regions.get(id);
        const ink = await sharp(part.image).ensureAlpha().raw().toBuffer();
        paint(pixels, box.width, box.height, { left: part.left - box.left, top: part.top - box.top,
          imageData: { width: part.width, height: part.height, data: ink } });
      }
    }
    const tint = tintChroma(row.tint);
    if (tint) for (let p = 0; p < pixels.length; p += 4) if (pixels[p + 3]) tintPixel(pixels, p, tint);
    const layer = { name: row.name, left: box.left + (row.x || 0) * outputScale, top: box.top + (row.y || 0) * outputScale, hidden: !!row.hidden,
      imageData: { width: box.width, height: box.height, data: pixels } };
    layers.push({ group: canonicalLayerGroup(row), layer });
  }
  return { colors: layers, rows, fills: [] };
}

export async function buildSheetPsd(document, outputScale = 1) {
  const { width, height, data } = document.raster;
  const { colors: layers, rows } = await sheetLayers(document, outputScale);
  const designGroupHidden = !!rows[0].designGroupHidden;
  const composite = Buffer.alloc(data.length);
  layers.forEach(({ layer }, index) => {
    if (!isLayerHidden(rows[index], designGroupHidden)) paint(composite, width, height, layer);
  });
  return writePsdBuffer({ width, height, imageData: { width, height, data: composite }, children: [
    { name: 'Original artwork (reference)', hidden: true, imageData: { width, height, data } }, ...folders(layers, designGroupHidden),
  ] }, { generateThumbnail: false, noBackground: true, trimImageData: false });
}

// Use the same reviewed pixels, stacking, visibility and tints as the PSD.
// A selected object keeps its own bounds even when dragged outside the artboard.
export async function renderToolSource(document, target, outputScale = 1, { allowEmpty = false } = {}) {
  const { colors, fills, rows } = document.parts ? await sheetLayers(document, outputScale) : await objectLayers(document);
  const composition = target === 'composition';
  const entries = colors.filter(({ group }, index) =>
    !isLayerHidden(rows[index], rows[0]?.designGroupHidden) &&
    (composition || (target === BACKGROUND_DESIGN ? group === BACKGROUND_DESIGN : String(rows[index].ids[0]) === target)));
  const layers = [...(composition ? fills : []), ...entries.map(entry => entry.layer)];
  if (!layers.length && !allowEmpty) throw layerError('Choose a visible layer to use this tool.');
  let { width, height } = document.raster;
  let left = 0, top = 0;
  if (!composition) {
    left = Math.min(...layers.map(layer => layer.left));
    top = Math.min(...layers.map(layer => layer.top));
    width = Math.max(...layers.map(layer => layer.left + layer.imageData.width)) - left;
    height = Math.max(...layers.map(layer => layer.top + layer.imageData.height)) - top;
  }
  if (width * height > MAX_LAYER_PIXELS) throw layerError('Move the selected objects closer together or choose a single layer.', 413);
  const pixels = Buffer.alloc(width * height * 4);
  for (const layer of layers) paint(pixels, width, height, { ...layer, left: layer.left - left, top: layer.top - top });
  if (!allowEmpty && !pixels.some((value, i) => i % 4 === 3 && value)) throw layerError('The selection is empty.');
  return sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

export async function upscaledSheetDocument({ job, source, parts }, scale) {
  const raster = await readRaster(await renderSheetImage(source, job.width * scale, job.height * scale));
  const outputParts = [];
  for (const part of parts) {
    const bounds = sheetPartBounds(part, scale);
    const image = await renderSheetImage(part.image, bounds.width, bounds.height, part);
    outputParts.push({ ...bounds, image });
  }
  return { raster, parts: outputParts, objects: job.objects, review: job.review };
}

export async function buildUpscaledSheetPsd(assets, scale) {
  return buildSheetPsd(await upscaledSheetDocument(assets, scale), scale);
}

export async function layerOutputDocument(assets, scale) {
  if (scale > 1) return upscaledSheetDocument(assets, scale);
  return {
    objects: assets.job.objects, review: assets.job.review, parts: assets.parts, backdrop: assets.backdrop,
    raster: await readRaster(assets.source), owners: assets.owners && await readOwners(assets.owners),
  };
}
