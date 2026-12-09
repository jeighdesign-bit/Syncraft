import sharp from 'sharp';
import { localOpenAiSettings, localOpenAiUniversalSize } from '../localOpenAiExtraction.mjs';
import { edgeCoverage, unmatteInk } from './layerEdges.mjs';
import { BACKGROUND_DESIGN, initialReview, layerError, sheetStackRows } from './review.mjs';
import { MAX_LAYER_PIXELS } from './sheetOutput.mjs';
import { removeFrameBackground } from './removeFrameBackground.mjs';
import { locateTransparentObject } from './insetCards.mjs';
import { clusteredSheetRegions, packedSheetRegions, sheetRegions } from './sheetGutters.mjs';
import { sourceRegisteredCutouts } from './sourceRegisteredCutouts.mjs';
import { components } from './flatPatterns.mjs';
import { whiteSheetPrompt } from './whiteSheetPrompt.mjs';

const size = 2048;
const columns = 3;
export const whiteSheetFormat = 'white-object-sheet-v1';
export const registeredWhiteSheetFormat = 'white-object-sheet-v2';
export const backgroundRemovedSheetFormat = 'white-object-sheet-birefnet-v1';
export const packedBackgroundRemovedSheetFormat = 'white-object-sheet-birefnet-packed-v2';
const maxPackedPieces = 12;
// A complete piece can have disconnected ink. Keep all candidates for
// registration and let composition verification reject incorrect groupings.
const maxDetectedRegions = 24;
const paper = 0xffffffff;

function cellAt(i, sheetWidth = size, sheetHeight = size, count = columns) {
  const col = i % count, row = Math.floor(i / count);
  const left = Math.floor(col * sheetWidth / count), top = Math.floor(row * sheetHeight / count);
  return { left, top, width: Math.floor((col + 1) * sheetWidth / count) - left,
    height: Math.floor((row + 1) * sheetHeight / count) - top };
}

function sourceFrame(cell, width, height) {
  const scale = Math.min(cell.width / width, cell.height / height) * .875;
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  return { left: Math.floor((cell.width - w) / 2), top: Math.floor((cell.height - h) / 2), width: w, height: h };
}

async function extractCell(pixels, info, box) {
  const { width, height } = box;
  const image = await sharp(pixels, { raw: info }).extract(box).raw().toBuffer();
  const outside = new Uint8Array(width * height);
  const queue = new Int32Array(outside.length);
  let end = 0;
  function visit(p) {
    const i = p * 4;
    if (outside[p] || Math.min(image[i], image[i + 1], image[i + 2]) < 246) return;
    outside[p] = 1;
    queue[end++] = p;
  }
  for (let x = 0; x < width; x++) {
    visit(x);
    visit((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    visit(y * width);
    visit(y * width + width - 1);
  }
  for (let i = 0; i < end; i++) {
    const p = queue[i], x = p % width;
    if (x) visit(p - 1);
    if (x < width - 1) visit(p + 1);
    if (p >= width) visit(p - width);
    if (p < outside.length - width) visit(p + width);
  }

  let left = width, right = -1, top = height, bottom = -1, count = 0;
  for (let p = 0; p < outside.length; p++) {
    if (outside[p]) {
      image[p * 4 + 3] = 0;
      continue;
    }
    const x = p % width, y = Math.floor(p / width);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
    count++;
  }
  if (count < 64) return null;
  return { image, outside, left, top, width: right - left + 1, height: bottom - top + 1 };
}

async function readSheet(sheet, allowRectangle = false) {
  const raster = sharp(sheet, { limitInputPixels: size * size });
  const metadata = await raster.metadata();
  if (allowRectangle ? Math.min(metadata.width, metadata.height) < 1024 || Math.max(metadata.width, metadata.height) > 3840
    : metadata.width !== size || metadata.height !== size) throw layerError('The VELA sheet has an unexpected size.', 422);
  return raster.flatten({ background: '#fff' }).toColourspace('srgb')
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
}

async function whiteCanvas(width, height, background = '#fff') {
  const image = await sharp({ create: { width, height, channels: 4, background } }).png().toBuffer();
  return { id: 0, name: 'Canvas', group: '', left: 0, top: 0, width, height, image, visibleDesignCutouts: true };
}

// Keep the original interpretation of already saved object sheets.
export async function readWhiteComposition(source, sheet) {
  const { data, info } = await readSheet(sheet);
  const { width, height } = await sharp(source).metadata();
  const scale = Math.min(1, width / size, height / size);
  const originX = Math.floor((width - size * scale) / 2);
  const originY = Math.floor((height - size * scale) / 2);
  const parts = [{ ...await whiteCanvas(width, height), sheetArrangement: true }];
  for (let i = 0; i < columns * columns; i++) {
    const box = cellAt(i);
    const tile = await extractCell(data, info, box);
    if (!tile) continue;
    if (tile.left === 0 || tile.top === 0 || tile.left + tile.width === box.width || tile.top + tile.height === box.height) {
      throw layerError('Objects cross the white space between VELA cells. The generated sheet is available in the generation log.', 422);
    }
    const layerWidth = Math.max(1, Math.round(tile.width * scale));
    const layerHeight = Math.max(1, Math.round(tile.height * scale));
    const id = parts.length;
    const layer = await sharp(tile.image, { raw: { width: box.width, height: box.height, channels: 4 } })
      .extract({ left: tile.left, top: tile.top, width: tile.width, height: tile.height })
      .resize(layerWidth, layerHeight, { fit: 'fill' }).png().toBuffer();
    parts.push({ id, name: 'Layer ' + id, group: '', pixelSource: 'vela-sheet',
      left: originX + Math.round((box.left + tile.left) * scale),
      top: originY + Math.round((box.top + tile.top) * scale), width: layerWidth, height: layerHeight, image: layer });
  }
  if (parts.length < 2) throw layerError('VELA returned a blank sheet.', 422);
  return parts;
}

function cleanWhiteEdges({ image, outside, left, top, width, height }, stride) {
  const original = Buffer.from(image);
  for (let y = top; y < top + height; y++) for (let x = left; x < left + width; x++) {
    const p = y * stride + x;
    if (outside[p] || ![p - 1, p + 1, p - stride, p + stride].some(n => outside[n])) continue;
    const color = original.readUInt32LE(p * 4);
    let alpha = 1;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const q = p + dy * stride + dx;
      if (dx + x < left || dx + x >= left + width || dy + y < top || dy + y >= top + height || outside[q]) continue;
      const ink = original.readUInt32LE(q * 4);
      const coverage = edgeCoverage(color, paper, ink, 8);
      if (coverage !== null && coverage > .03) alpha = Math.min(alpha, coverage);
    }
    if (alpha < .98) image.writeUInt32LE(unmatteInk(color, paper, alpha), p * 4);
  }
}

const registrationError = () => layerError('VELA changed the artwork layout or left out parts. Generate a new separation to keep the original composition.', 422);

function verifyNearbyColors(first, second, width, height) {
  const radius = Math.max(1, Math.round(Math.max(width, height) * .01));
  const block = 24, columns = Math.ceil(width / block);
  const errors = new Uint16Array(columns * Math.ceil(height / block));
  let mismatch = 0;
  const close = (i, j) => Math.max(Math.abs(first[i] - second[j]),
    Math.abs(first[i + 1] - second[j + 1]), Math.abs(first[i + 2] - second[j + 2])) < 58;
  for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
    if (close(p * 3, p * 3)) continue;
    let found = false;
    for (let yy = Math.max(0, y - radius); yy <= Math.min(height - 1, y + radius) && !found; yy++) {
      for (let xx = Math.max(0, x - radius); xx <= Math.min(width - 1, x + radius); xx++) {
        if (close(p * 3, (yy * width + xx) * 3)) { found = true; break; }
      }
    }
    if (found) continue;
    mismatch++;
    const area = Math.floor(x / block) + Math.floor(y / block) * columns;
    if (++errors[area] > block * block * .25) throw registrationError();
  }
  if (mismatch > width * height * .035) throw registrationError();
}

async function compositionPreview(source, parts, width, height, background) {
  const scale = Math.min(1, 384 / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  const overlays = await Promise.all(parts.map(async part => {
    const left = Math.min(w - 1, Math.round(part.left * w / width));
    const top = Math.min(h - 1, Math.round(part.top * h / height));
    const right = Math.min(w, Math.round((part.left + part.width) * w / width));
    const bottom = Math.min(h, Math.round((part.top + part.height) * h / height));
    const input = await sharp(part.image).resize(Math.max(1, right - left), Math.max(1, bottom - top), { fit: 'fill' }).png().toBuffer();
    return { left, top, input };
  }));
  const keepAlpha = background !== '#fff';
  const composite = sharp({ create: { width: w, height: h, channels: 4, background } }).composite(overlays);
  const reference = sharp(source).toColourspace('srgb').resize(w, h, { fit: 'fill' });
  const [actual, expected] = await Promise.all([
    (keepAlpha ? composite : composite.removeAlpha()).raw().toBuffer(),
    (keepAlpha ? reference.ensureAlpha() : reference.flatten({ background })).raw().toBuffer(),
  ]);
  return { actual, expected, w, h, keepAlpha };
}

async function verifyComposition(source, parts, width, height, background = '#fff', allowNearby = false) {
  const { actual, expected, w, h, keepAlpha } = await compositionPreview(source, parts, width, height, background);
  if (allowNearby && !keepAlpha) {
    // The compact retry uses an independently verified, full-artboard plate
    // and individually matched cutouts. Check for missing and extra marks
    // while allowing small edge and halftone differences from generation.
    verifyNearbyColors(expected, actual, w, h);
    verifyNearbyColors(actual, expected, w, h);
    return;
  }
  let ink = 0, mismatch = 0;
  const block = 12, columns = Math.ceil(w / block);
  const localErrors = new Uint16Array(columns * Math.ceil(h / block));
  for (let p = 0; p < w * h; p++) {
    const k = p * (keepAlpha ? 4 : 3);
    const a = keepAlpha ? actual[k + 3] / 255 : 1, b = keepAlpha ? expected[k + 3] / 255 : 1;
    const tone = Math.min(expected[k], expected[k + 1], expected[k + 2], actual[k], actual[k + 1], actual[k + 2]);
    const difference = Math.max(Math.abs(a - b) * 255, Math.abs(a * actual[k] - b * expected[k]),
      Math.abs(a * actual[k + 1] - b * expected[k + 1]), Math.abs(a * actual[k + 2] - b * expected[k + 2]));
    if (keepAlpha ? Math.max(a, b) > .05 : tone < 242) ink++;
    if (difference < 58) continue;
    mismatch++;
    const area = Math.floor((p % w) / block) + Math.floor(Math.floor(p / w) / block) * columns;
    if (++localErrors[area] > block * block * .65) throw registrationError();
  }
  if (!ink || mismatch > ink * .09) throw registrationError();
}

function compositionStack(parts) {
  return sheetStackRows(initialReview(parts)).map(row => parts.find(part => part.id === row.ids[0]));
}

async function locateMissingObject(source, parts, width, height) {
  // Limit retries to an isolated missing region on a verified solid ground.
  if (parts?.[0]?.name !== 'Base color' || parts.length < 2) return null;
  const { actual, expected, w, h } = await compositionPreview(source, compositionStack(parts), width, height, '#fff');
  const background = await sharp(parts[0].image).resize(1, 1).removeAlpha().raw().toBuffer();
  const cell = 12, columns = Math.ceil(w / cell), rows = Math.ceil(h / cell);
  const missing = new Uint16Array(columns * rows), unexpected = new Uint16Array(columns * rows);
  const radius = Math.max(1, Math.round(Math.max(w, h) * .01));
  for (let y = 0, index = 0; y < h; y++) for (let x = 0; x < w; x++, index += 3) {
    const distance = (a, b, offset) => Math.max(Math.abs(a[index] - b[offset]),
      Math.abs(a[index + 1] - b[offset + 1]), Math.abs(a[index + 2] - b[offset + 2]));
    if (distance(expected, actual, index) < 58) continue;
    const isMissing = distance(actual, background, 0) < 24;
    const [from, to] = isMissing ? [expected, actual] : [actual, expected];
    let matched = false;
    for (let yy = Math.max(0, y - radius); yy <= Math.min(h - 1, y + radius) && !matched; yy++) {
      for (let xx = Math.max(0, x - radius); xx <= Math.min(w - 1, x + radius); xx++) {
        if (distance(from, to, (yy * w + xx) * 3) < 58) { matched = true; break; }
      }
    }
    if (matched) continue;
    const tile = Math.floor(y / cell) * columns + Math.floor(x / cell);
    if (isMissing) missing[tile]++;
    else unexpected[tile]++;
  }
  const regions = components(Uint8Array.from(missing, count => Number(count >= 18)), columns, rows)?.regions;
  if (regions?.length !== 1) return null;
  const [{ left, top, right, bottom }] = regions;
  if ((right - left + 1) * (bottom - top + 1) > columns * rows * .42) return null;
  let noise = 0;
  for (let i = 0; i < missing.length; i++) {
    const x = i % columns, y = Math.floor(i / columns);
    if (x < left - 1 || x > right + 1 || y < top - 1 || y > bottom + 1) {
      if (missing[i] + unexpected[i] >= 22) return null;
      noise += missing[i] + unexpected[i];
    } else if (unexpected[i] >= 30) return null;
  }
  if (noise > w * h * .012) return null;
  return {
    left: Math.floor(left * cell * width / w),
    top: Math.floor(top * cell * height / h),
    right: Math.ceil(Math.min(w, (right + 1) * cell) * width / w),
    bottom: Math.ceil(Math.min(h, (bottom + 1) * cell) * height / h),
  };
}

export async function readRegisteredWhiteComposition(source, sheet) {
  const { data, info } = await readSheet(sheet);
  const { width, height } = await sharp(source).metadata();
  const objects = [];
  let pixels = width * height;
  for (let i = 0; i < columns * columns; i++) {
    const cell = cellAt(i);
    const frame = sourceFrame(cell, width, height);
    const tile = await extractCell(data, info, cell);
    if (!tile) continue;
    const x = Math.max(tile.left, frame.left), y = Math.max(tile.top, frame.top);
    const right = Math.min(tile.left + tile.width, frame.left + frame.width);
    const bottom = Math.min(tile.top + tile.height, frame.top + frame.height);
    const spill = Math.max(x - tile.left, y - tile.top, tile.left + tile.width - right, tile.top + tile.height - bottom);
    if (right <= x || bottom <= y || spill > 3) throw registrationError();
    const left = Math.floor((x - frame.left) * width / frame.width);
    const top = Math.floor((y - frame.top) * height / frame.height);
    const w = Math.ceil((right - frame.left) * width / frame.width) - left;
    const h = Math.ceil((bottom - frame.top) * height / frame.height) - top;
    pixels += w * h;
    if (pixels > MAX_LAYER_PIXELS) throw layerError('The returned layers exceed the HD layer size limit.', 413);
    cleanWhiteEdges(tile, cell.width);
    const image = await sharp(tile.image, { raw: { width: cell.width, height: cell.height, channels: 4 } })
      .extract(frame).resize(width, height, { fit: 'fill', kernel: 'linear' })
      .extract({ left, top, width: w, height: h }).png().toBuffer();
    const id = objects.length + 1;
    objects.push({ id, name: 'Layer ' + id, group: '', pixelSource: 'vela-sheet', left, top, width: w, height: h, image });
  }
  if (!objects.length) throw layerError('VELA returned a blank sheet.', 422);
  await verifyComposition(source, objects, width, height);
  return [{ ...await whiteCanvas(width, height), originalLayout: true, packedBackdropChecked: true }, ...objects];
}

function alphaBounds(data, width, height, threshold = 1) {
  let left = width, top = height, right = 0, bottom = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (data[(y * width + x) * 4 + 3] < threshold) continue;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + 1);
    bottom = Math.max(bottom, y + 1);
  }
  return right > left ? { left, top, width: right - left, height: bottom - top } : null;
}

async function rejectRepeatedSource(source, sheet, count) {
  const { width, height } = await sharp(source).metadata();
  const reference = await sharp(source).flatten({ background: '#fff' }).toColourspace('srgb')
    .resize(48, 48, { fit: 'fill' }).raw().toBuffer();
  let copies = 0;
  for (let i = 0; i < count * count; i++) {
    const cell = cellAt(i, sheet.info.width, sheet.info.height, count), frame = sourceFrame(cell, width, height);
    const candidate = await sharp(sheet.data, { raw: sheet.info }).removeAlpha()
      .extract({ ...frame, left: cell.left + frame.left, top: cell.top + frame.top })
      .resize(48, 48, { fit: 'fill' }).raw().toBuffer();
    let error = 0, marked = 0, matched = 0;
    for (let p = 0; p < reference.length; p += 3) {
      const distance = Math.max(Math.abs(reference[p] - candidate[p]), Math.abs(reference[p + 1] - candidate[p + 1]),
        Math.abs(reference[p + 2] - candidate[p + 2]));
      error += distance;
      if (Math.min(reference[p], reference[p + 1], reference[p + 2]) >= 235) continue;
      marked++;
      if (distance < 45) matched++;
    }
    if (marked >= 24 && matched / marked >= .85 && error / (reference.length / 3) < 22 && ++copies > 1) {
      throw layerError('VELA repeated the full artwork instead of isolating its objects. Generate a new separation.', 422);
    }
  }
}

function compareCutout(opaque, transparent) {
  let ink = 0, lost = 0, visible = 0;
  for (let i = 0; i < opaque.length; i += 4) {
    if (transparent[i + 3] >= 48) visible++;
    const tone = Math.min(opaque[i], opaque[i + 1], opaque[i + 2]);
    if (tone >= 224) continue;
    ink++;
    const alpha = transparent[i + 3] / 255;
    let loss = 0;
    for (let c = 0; c < 3; c++) loss = Math.max(loss, (1 - alpha) * 255 + alpha * transparent[i + c] - opaque[i + c]);
    if (loss > 64) lost++;
  }
  return { occupied: ink >= 24 || visible >= 24, incomplete: ink >= 24 && lost > Math.max(12, ink * .12) };
}

function lostBaseSample(opaque, width, height, sourcePreview) {
  let left = width, right = 0, top = height, bottom = 0, visible = 0;
  const stride = 3;
  for (let y = 0; y < height; y += stride) for (let x = 0; x < width; x += stride) {
    const p = (y * width + x) * 4;
    if (Math.min(opaque[p], opaque[p + 1], opaque[p + 2]) >= 224) continue;
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
    visible++;
  }
  const samples = ((right - left) / stride + 1) * ((bottom - top) / stride + 1);
  if (right - left < 24 || bottom - top < 24 || visible < samples * .96) return null;
  const center = (Math.floor((top + bottom) / 2) * width + Math.floor((left + right) / 2)) * 4;
  const rgb = opaque.subarray(center, center + 3);
  const matches = (data, p) => rgb.every((value, c) => Math.abs(value - data[p + c]) <= 20);
  let even = 0;
  for (let y = top; y <= bottom; y += stride) for (let x = left; x <= right; x += stride) {
    if (matches(opaque, (y * width + x) * 4)) even++;
  }
  // A small generated swatch can include an antialiased perimeter. Its
  // rectangular footprint and the broad matching source color still have
  // to pass the checks above and below.
  if (even < samples * .94) return null;
  let present = 0;
  for (let i = 0; i < sourcePreview.length; i += 4) {
    if (sourcePreview[i + 3] === 255 && matches(sourcePreview, i)) present++;
  }
  if (present < sourcePreview.length / 4 * .35) return null;
  // A flat swatch specifies a base color even if BiRefNet sees it as
  // background. No object contours are derived from the opaque sheet.
  return { width: 1, height: 1, data: Buffer.from([...rgb, 255]) };
}

const incompleteCutout = () => layerError('Background Remover dropped part of an object. The VELA sheet was saved for retry.', 422);

async function recoverCutout({ cell, opaque }, removeBackground) {
  // Send the entire whitespace-separated area, including all padding and
  // loose printed details, back through the same model as the only subject.
  const frame = sourceFrame({ width: size, height: size }, cell.width, cell.height);
  const tile = await sharp(opaque, { raw: { width: cell.width, height: cell.height, channels: 4 } })
    .removeAlpha().resize(frame.width, frame.height, { fit: 'fill' }).extend({ left: frame.left, top: frame.top,
      right: size - frame.left - frame.width, bottom: size - frame.top - frame.height, background: '#fff' }).png().toBuffer();
  const cutout = sharp(await removeBackground(tile), { limitInputPixels: size * size });
  const metadata = await cutout.metadata();
  if (!metadata.hasAlpha || metadata.width !== size || metadata.height !== size) throw incompleteCutout();
  return cutout.extract(frame).resize(cell.width, cell.height, { fit: 'fill', kernel: 'linear' })
    .toColourspace('srgb').raw().toBuffer();
}

export async function readBackgroundRemovedComposition(source, sheet, { removeBackground = removeFrameBackground, savedCutout, saveCutout, saveRepairDraft, grid, packedLayout = false } = {}) {
  const count = grid === 2 ? 2 : columns;
  const rawSheet = await readSheet(sheet, true);
  const { width: sheetWidth, height: sheetHeight } = rawSheet.info;
  await rejectRepeatedSource(source, rawSheet, count);
  const { width, height } = await sharp(source).metadata();
  let cutout;
  try { cutout = (await savedCutout?.()) ?? await removeBackground(sheet); }
  catch (cause) {
    const error = layerError('Background Remover could not process the saved VELA sheet. Retry background removal.', 502);
    error.cause = cause;
    throw error;
  }
  const raster = sharp(cutout, { limitInputPixels: size * size });
  const metadata = await raster.metadata();
  if (!metadata.hasAlpha || metadata.width !== sheetWidth || metadata.height !== sheetHeight) {
    throw layerError('Background Remover returned a cutout with unexpected dimensions or no transparency.', 422);
  }
  const transparent = await raster.toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  await saveCutout?.(cutout, false);
  const regions = packedLayout ? null : sheetRegions(transparent, count);
  const sourcePreview = await sharp(source).resize({ width: 384, height: 384, fit: 'inside', withoutEnlargement: true })
    .toColourspace('srgb').ensureAlpha().raw().toBuffer();
  const background = sourcePreview.some((value, i) => i % 4 === 3 && value < 245) ? '#00000000' : '#fff';
  const packed = () => packedSheetRegions(transparent, rawSheet.data, columns * columns);
  let hasGutterDraft = false;
  const assemble = async (cells, { registered, retryRemoval, reliable, reportDraft = true }) => {
    const { tiles, updatedCutout } = await readCutoutRegions(cells, rawSheet, transparent,
      { width, height, registered, allowSwatch: packedLayout, allowPlate: packedLayout && background === '#fff',
        sourcePreview, removeBackground: retryRemoval ? removeBackground : null });
    if (updatedCutout) {
      cutout = await sharp(transparent.data, { raw: transparent.info }).png().toBuffer();
      await saveCutout?.(cutout, false);
    }
    if (!tiles) throw incompleteCutout();
    await saveCutout?.(cutout, true);
    if (packedLayout) return registerPackedComposition(source, tiles, width, height, background, sourcePreview,
      reportDraft && saveRepairDraft ? draft => {
        hasGutterDraft = true;
        saveRepairDraft(draft);
      } : undefined);
    try {
      const objects = await registerSheetComposition(source, tiles, width, height, background, count === 2);
      return [{ ...await whiteCanvas(width, height, background), originalLayout: true, packedBackdropChecked: true }, ...objects];
    } catch (error) {
      if (error.status !== 422 || !reliable) throw error;
      const plate = count === 2 && background === '#fff' && fullBackdropPlacement(tiles[0], width, height);
      const backdrop = plate ? (await placeCutouts([tiles[0]], [plate], width, height))[0] : null;
      const cards = await Promise.all(tiles.slice(backdrop ? 1 : 0).map(async tile => ({ ...tile.cut,
        data: await cutoutRaster(tile).extract(tile.cut).raw().toBuffer() })));
      const rescued = await sourceRegisteredCutouts(source, cards, { backdrop });
      if (!rescued) throw error;
      const stack = sheetStackRows(initialReview(rescued)).map(row => rescued[row.ids[0]]);
      await verifyComposition(source, stack, width, height, background, Boolean(backdrop));
      return rescued;
    }
  };
  if (packedLayout) {
    const compact = packedSheetRegions(transparent, rawSheet.data, maxPackedPieces, { compact: true });
    const broad = packedSheetRegions(transparent, rawSheet.data, maxPackedPieces);
    // Some designs contain white gaps inside a single badge or text block.
    // Prefer the narrow gutters so nearby objects stay independently editable.
    if (broad && compact && broad.length < compact.length) {
      try { return await assemble(compact, {}); }
      catch (error) { if (error.status !== 422) throw error; }
      try { return await assemble(broad, {}); }
      catch (error) { if (error.status !== 422) throw error; }
    }
    try {
      const cells = compact ?? broad ?? [{ left: 0, top: 0, width: sheetWidth, height: sheetHeight }];
      return await assemble(cells, { retryRemoval: true });
    } catch (error) {
      if (error.status !== 422) throw error;
      const bounds = await clusteredSheetRegions(transparent, rawSheet.data, maxDetectedRegions);
      // Use cluster locations only when each returned cutout fits a separate
      // rectangle. Overlapping rectangles would need another silhouette mask.
      if (!bounds || bounds.some((first, i) => bounds.slice(i + 1).some(second =>
        first.left < second.left + second.width && second.left < first.left + first.width &&
        first.top < second.top + second.height && second.top < first.top + first.height))) throw error;
      try { return await assemble(bounds, { retryRemoval: bounds.length > (compact?.length ?? 0), reportDraft: !hasGutterDraft }); }
      catch (clusterError) {
        if (clusterError.status !== 422) throw clusterError;
        error.cause = clusterError;
        throw error;
      }
    }
  }
  const irregular = !regions && packed();
  if (irregular) return assemble(irregular, { reliable: true, retryRemoval: true });
  try {
    const cells = regions ?? Array.from({ length: count * count }, (_, i) => cellAt(i, sheetWidth, sheetHeight, count));
    return await assemble(cells, { registered: true, reliable: Boolean(regions), retryRemoval: true });
  } catch (error) {
    if (error.status !== 422) throw error;
    const alternative = packed();
    if (!alternative) throw error;
    try { return await assemble(alternative, { reliable: true }); }
    catch (alternativeError) {
      if (alternativeError.status !== 422) throw alternativeError;
      error.cause = alternativeError;
      throw error;
    }
  }
}

async function readCutoutRegions(cells, rawSheet, transparent, { width, height, registered, removeBackground,
  allowSwatch, allowPlate = false, plateOnly = false, sourcePreview }) {
  const areas = [];
  for (const cell of cells) {
    const frame = registered ? sourceFrame(cell, width, height) : null;
    const [opaque, rgba] = await Promise.all([rawSheet, transparent].map(({ data, info }) =>
      sharp(data, { raw: info }).extract(cell).raw().toBuffer()));
    const { occupied, incomplete } = compareCutout(opaque, rgba);
    if (occupied) {
      const sample = allowSwatch && incomplete && !areas.some(area => area.sample) &&
        lostBaseSample(opaque, cell.width, cell.height, sourcePreview);
      const plate = allowPlate && !sample && opaqueBackdrop(opaque, cell, width, height);
      areas.push({ cell, frame, opaque, rgba, sample, plate, incomplete: incomplete && !sample && !plate });
    }
  }
  const incomplete = areas.filter(area => area.incomplete);
  if (incomplete.length > 2 || (incomplete.length && !removeBackground)) throw incompleteCutout();
  if (incomplete.length) {
    const recovered = await Promise.allSettled(incomplete.map(area => recoverCutout(area, removeBackground)));
    let restored = 0;
    for (const [i, result] of recovered.entries()) {
      if (result.status === 'rejected' || compareCutout(incomplete[i].opaque, result.value).incomplete) continue;
      restored++;
      incomplete[i].rgba = result.value;
      const { left, top, width, height } = incomplete[i].cell;
      for (let y = 0; y < height; y++) result.value.copy(transparent.data, ((top + y) * transparent.info.width + left) * 4,
        y * width * 4, (y + 1) * width * 4);
    }
    if (restored < incomplete.length) return { updatedCutout: restored > 0, tiles: null };
  }

  const tiles = [];
  for (const { cell, frame, opaque, rgba, sample, plate } of areas) {
    if (sample) {
      tiles.push({ sample });
      continue;
    }
    const cut = alphaBounds(rgba, cell.width, cell.height) ?? plate;
    if (!cut) throw incompleteCutout();
    const signal = alphaBounds(rgba, cell.width, cell.height, 48) ?? plate;
    if (!signal || (!(plateOnly && plate) && (signal.left === 0 || signal.top === 0 ||
      signal.left + signal.width === cell.width || signal.top + signal.height === cell.height))) throw registrationError();
    tiles.push({ opaque, rgba, cell, frame, cut, signal, plate });
  }
  if (!tiles.length) throw layerError('Background Remover returned a blank sheet.', 422);
  return { tiles, updatedCutout: incomplete.length > 0 };
}

async function registerPackedComposition(source, tiles, width, height, background, sourcePreview, saveRepairDraft) {
  const orderedTiles = [...tiles.filter(tile => tile.sample), ...tiles.filter(tile => !tile.sample)];
  const cards = await Promise.all(orderedTiles.map(async tile => tile.sample ?? ({
    ...tile.cut, data: await cutoutRaster(tile).extract(tile.cut).raw().toBuffer(),
  })));
  // A textured field cannot be recreated from a solid color swatch. A
  // complete regenerated plate can instead be aligned to the artboard.
  if (background === '#fff' && tiles.length > 1) {
    let plates = tiles.filter(tile => !tile.sample && fullBackdropPlacement(tile, width, height));
    if (plates.length > 1) plates = plates.filter(tile => opaqueBackdrop(tile.opaque, tile.cell, width, height));
    if (plates.length === 1 && tiles.every(tile => !tile.sample)) {
      const ordered = [plates[0], ...tiles.filter(tile => tile !== plates[0])];
      try {
        const objects = await registerSheetComposition(source, ordered, width, height, background, true, true);
        await verifyBackdropSeparation(objects[0], objects.slice(1));
        return backgroundPlateComposition(width, height, objects);
      } catch (error) { if (error.status !== 422) throw error; }
    }
  }
  const parts = await sourceRegisteredCutouts(source, cards, { requireSeparateGround: true });
  if (parts) {
    try {
      const stack = compositionStack(parts);
      await verifyComposition(source, stack, width, height, background, parts[0].name === 'Base color');
      return parts;
    } catch (error) { if (error.status !== 422) throw error; }
  }
  if (saveRepairDraft && background === '#fff') {
    const partial = parts ?? await sourceRegisteredCutouts(source, cards, { requireSeparateGround: true, keepPartial: true });
    const bounds = await locateMissingObject(source, partial, width, height);
    if (bounds) saveRepairDraft({ parts: partial, bounds });
    else {
      const foreground = await placeBackdropRepairObjects(source, orderedTiles, width, height);
      if (foreground.length) saveRepairDraft({ foreground, width, height });
    }
  }
  // For transparent or white artwork, a base sample on the white sheet
  // may be invisible. The original still provides a placement reference.
  let white = 0;
  for (let i = 0; i < sourcePreview.length; i += 4) {
    if (Math.min(sourcePreview[i], sourcePreview[i + 1], sourcePreview[i + 2]) >= 240) white++;
  }
  if (orderedTiles[0]?.sample || (background === '#fff' && white < sourcePreview.length / 4 * .23)) throw registrationError();
  const objects = await registerSheetComposition(source, tiles, width, height, background, false);
  return [{ ...await whiteCanvas(width, height, background), originalLayout: true,
    packedBackdropChecked: true, backgroundObjectsChecked: true }, ...objects];
}

async function backgroundPlateComposition(width, height, [plate, ...foreground], groupedBackground = Boolean(plate.groupedBackground)) {
  return [{ ...await whiteCanvas(width, height), originalLayout: true, packedBackdropChecked: true, backgroundObjectsChecked: true,
    ...(groupedBackground && { groupedBackground }) },
    { ...plate, name: groupedBackground ? 'Background artwork (grouped)' : 'Background artwork', group: BACKGROUND_DESIGN },
    ...foreground];
}

async function placementOnSource(tile, target, width, height, checkWhiteInk) {
  const data = await cutoutRaster(tile).extract(tile.cut).raw().toBuffer();
  const card = { ...tile.cut, data };
  let match = await locateTransparentObject(card, target);
  if (!match && checkWhiteInk) {
    // Search a temporary copy for colored landmarks. Placement below uses
    // the original provider cutout, including its white ink and alpha.
    for (let i = 0; i < data.length; i += 4) {
      if (Math.min(data[i], data[i + 1], data[i + 2]) >= 243) data[i + 3] = 0;
    }
    match = await locateTransparentObject(card, target);
  }
  if (!match) return null;
  const left = Math.round(match.x * width / target.width), top = Math.round(match.y * height / target.height);
  return { left, top, width: Math.min(width - left, Math.round(match.w * width / target.width)),
    height: Math.min(height - top, Math.round(match.h * height / target.height)) };
}

async function registrationReference(source) {
  const { data, info } = await sharp(source).resize({ width: 420, height: 600, fit: 'inside', withoutEnlargement: true })
    .toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { ...info, data };
}

async function placeBackdropRepairObjects(source, tiles, width, height) {
  // A backdrop repair can retain reliably located interior pieces. Bigger
  // edge panels stay with the regenerated backdrop so their angles and
  // interlocking details remain coherent.
  const target = await registrationReference(source);
  const margin = Math.min(width, height) * .012;
  const candidates = [], positions = [];
  for (const tile of tiles) {
    if (tile.sample || fullBackdropPlacement(tile, width, height)) continue;
    const position = await placementOnSource(tile, target, width, height, true);
    if (!position || [position.left, position.top, width - position.left - position.width,
      height - position.top - position.height].filter(distance => distance < margin).length > 1 ||
      position.width * position.height > width * height * .32 ||
      positions.some(previous => Math.abs(previous.left - position.left) < margin && Math.abs(previous.top - position.top) < margin)) continue;
    candidates.push(tile);
    positions.push(position);
  }
  return placeCutouts(candidates, positions, width, height);
}

async function verifyBackdropSeparation(plate, foreground) {
  const width = plate.width, height = plate.height;
  const ratio = Math.min(1, 384 / Math.max(width, height));
  const w = Math.max(1, Math.round(width * ratio)), h = Math.max(1, Math.round(height * ratio));
  const base = await sharp(plate.image).resize(w, h, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
  for (const part of foreground) {
    const left = Math.min(w - 1, Math.round(part.left * ratio)), top = Math.min(h - 1, Math.round(part.top * ratio));
    const ow = Math.min(w - left, Math.max(1, Math.round(part.width * ratio)));
    const oh = Math.min(h - top, Math.max(1, Math.round(part.height * ratio)));
    const pixels = await sharp(part.image).resize(ow, oh, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
    let ink = 0, same = 0;
    for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) {
      const i = (y * ow + x) * 4, j = ((y + top) * w + x + left) * 4;
      if (pixels[i + 3] < 230) continue;
      ink++;
      if (Math.max(Math.abs(pixels[i] - base[j]), Math.abs(pixels[i + 1] - base[j + 1]),
        Math.abs(pixels[i + 2] - base[j + 2])) <= 38) same++;
    }
    if (ink >= 32 && same > ink * .7) throw registrationError();
  }
}

async function preserveExposedBackdrop(source, plate, foreground) {
  const { width, height } = plate;
  const feather = Math.max(3, Math.round(Math.min(width, height) * .004));
  const images = await Promise.all([source, plate.image].map(image => sharp(image)
    .toColourspace('srgb').ensureAlpha().raw().toBuffer()));
  const [native, generated] = images;
  const patches = [];
  for (const part of foreground) {
    const left = part.left - feather, top = part.top - feather;
    const right = part.left + part.width + feather, bottom = part.top + part.height + feather;
    if (left < 0 || top < 0 || right > width || bottom > height) return null;
    const neighbors = [
      ...Array.from({ length: 20 }, (_, i) => [left + Math.floor(i * (right - left) / 20), top]),
      ...Array.from({ length: 20 }, (_, i) => [left + Math.floor(i * (right - left) / 20), bottom - 1]),
      ...Array.from({ length: 20 }, (_, i) => [left, top + Math.floor(i * (bottom - top) / 20)]),
      ...Array.from({ length: 20 }, (_, i) => [right - 1, top + Math.floor(i * (bottom - top) / 20)]),
    ];
    const agreeing = neighbors.filter(([x, y]) => {
      const p = (y * width + x) * 4;
      return Math.max(Math.abs(native[p] - generated[p]), Math.abs(native[p + 1] - generated[p + 1]),
        Math.abs(native[p + 2] - generated[p + 2])) < 26;
    });
    if (agreeing.length < neighbors.length * .93) return null;
    patches.push({ left, top, right, bottom });
  }
  // Keep the original visible artwork. Only blend in the clean VELA field
  // beneath the previously registered foregrounds, with a verified seam.
  for (const { left, top, right, bottom } of patches) {
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
      const p = (y * width + x) * 4;
      const weight = Math.min(feather, x - left, y - top, right - 1 - x, bottom - 1 - y) / feather;
      for (let c = 0; c < 3; c++) native[p + c] += Math.round((generated[p + c] - native[p + c]) * weight);
    }
  }
  return sharp(native, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

async function verifyGroupedBackdrop(source, plate, foreground) {
  const { width, height } = plate;
  async function rebuild(objects) {
    const image = await preserveExposedBackdrop(source, plate, objects);
    if (!image) return null;
    const stack = [{ ...plate, image, groupedBackground: true }, ...objects];
    try {
      await verifyComposition(source, stack, width, height, '#fff', true);
      return stack;
    } catch (error) { if (error.status !== 422) throw error; }
    return null;
  }
  const combined = await rebuild(foreground);
  if (combined || foreground.length < 2) return combined;
  // Keep an unverifiable foreground on the preserved background. Only lift
  // the cutouts which can be moved without leaving a bad reconstruction.
  let verified = null;
  for (const part of foreground) {
    const result = await rebuild([...(verified?.slice(1) ?? []), part]);
    if (result) verified = result;
  }
  return verified;
}

async function registerSheetComposition(source, tiles, width, height, background, keepBackdrop, checkWhiteInk = false) {
  let placements = tiles.map(tile => framePlacement(tile, width, height));
  const backdrop = keepBackdrop && background === '#fff' && fullBackdropPlacement(tiles[0], width, height);
  if (backdrop) placements[0] = backdrop;
  let objects;
  try {
    objects = await placeCutouts(tiles, placements, width, height);
    await verifyComposition(source, objects, width, height, background, checkWhiteInk && Boolean(backdrop));
  } catch (error) {
    if (error.status !== 422) throw error;
    const target = await registrationReference(source);
    placements = await Promise.all(tiles.map(async (tile, i) => {
      if (i === 0 && backdrop) return backdrop;
      return await placementOnSource(tile, target, width, height, checkWhiteInk && Boolean(backdrop)) ?? placements[i];
    }));
    objects = await placeCutouts(tiles, placements, width, height);
    try {
      await verifyComposition(source, objects, width, height, background, checkWhiteInk && Boolean(backdrop));
    } catch (verification) {
      if (verification.status !== 422 || !backdrop || !checkWhiteInk) throw verification;
      const [plate, ...foreground] = objects;
      await verifyBackdropSeparation(plate, foreground);
      objects = await verifyGroupedBackdrop(source, plate, foreground);
      if (!objects) throw verification;
    }
  }
  return objects;
}

const cutoutRaster = ({ rgba, cell }) => sharp(rgba, { raw: { width: cell.width, height: cell.height, channels: 4 } });

// VELA sometimes packs a rectangular plate at a slightly different aspect
// ratio. Require a filled rectangle before allowing the source artboard to
// correct the proportions, then verify the recomposed artwork.
const backdropAspectTolerance = .27;

function opaqueBackdrop(data, cell, width, height) {
  let left = cell.width, top = cell.height, right = -1, bottom = -1, ink = 0;
  for (let y = 0; y < cell.height; y++) for (let x = 0; x < cell.width; x++) {
    const i = (y * cell.width + x) * 4;
    if (Math.min(data[i], data[i + 1], data[i + 2]) >= 244) continue;
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
    ink++;
  }
  const w = right - left + 1, h = bottom - top + 1;
  if (w < 100 || h < 100 || ink < w * h * .94 ||
      Math.abs(Math.log(w / h / (width / height))) > backdropAspectTolerance) return null;
  return { left, top, width: w, height: h };
}

function fullBackdropPlacement({ cell, cut, rgba, plate }, width, height) {
  // On a compact retry the first card can be a complete backdrop centered
  // anywhere within the area. The original artboard defines its placement.
  // A verified opaque VELA background is placed as a whole rectangle, just
  // like a printed artboard. Foreground silhouettes always use the remover.
  if (plate) return { left: 0, top: 0, width, height, opaqueFrame: plate, intactBackdrop: true };
  const change = Math.abs(Math.log(cut.width / cut.height / (width / height)));
  if (change > .09) return null;
  for (const y of [.04, .25, .5, .75, .96]) for (const x of [.04, .25, .5, .75, .96]) {
    const p = (cut.top + Math.floor(y * cut.height)) * cell.width + cut.left + Math.floor(x * cut.width);
    if (rgba[p * 4 + 3] < 240) return null;
  }
  const frame = alphaBounds(rgba, cell.width, cell.height, 220);
  return { left: 0, top: 0, width, height, opaqueFrame: frame ?? cut };
}

function framePlacement({ frame, cut, signal }, width, height) {
  if (!frame || signal.left < frame.left - 3 || signal.top < frame.top - 3 ||
    signal.left + signal.width > frame.left + frame.width + 3 || signal.top + signal.height > frame.top + frame.height + 3) return null;
  const left = Math.max(0, Math.floor((cut.left - frame.left) * width / frame.width));
  const top = Math.max(0, Math.floor((cut.top - frame.top) * height / frame.height));
  const right = Math.min(width, Math.ceil((cut.left + cut.width - frame.left) * width / frame.width));
  const bottom = Math.min(height, Math.ceil((cut.top + cut.height - frame.top) * height / frame.height));
  return { left, top, width: right - left, height: bottom - top, registered: true };
}

async function placeCutouts(tiles, placements, width, height) {
  const parts = [];
  let pixels = width * height, background = true;
  for (const [i, tile] of tiles.entries()) {
    const placement = placements[i];
    if (!placement || placement.width < 1 || placement.height < 1) throw registrationError();
    const { registered, opaqueFrame, intactBackdrop, ...bounds } = placement;
    pixels += bounds.width * bounds.height;
    if (pixels > MAX_LAYER_PIXELS) throw layerError('The returned layers exceed the HD layer size limit.', 413);
    // The remover defines every contour. The rectangle only describes where
    // to store the cutout and which transform restores its source coordinates.
    const raster = intactBackdrop
      ? sharp(tile.opaque, { raw: { width: tile.cell.width, height: tile.cell.height, channels: 4 } })
      : cutoutRaster(tile);
    const image = await (registered
      ? raster.extract(tile.frame).resize(width, height, { fit: 'fill', kernel: 'linear' }).extract(bounds)
      : raster.extract(opaqueFrame ?? tile.cut).resize(bounds.width, bounds.height, { fit: 'fill', kernel: 'linear' })).png().toBuffer();
    const { left, top, width: w, height: h } = bounds;
    const touchesEdge = Math.min(left / width, top / height, (width - left - w) / width, (height - top - h) / height) <= .03;
    background = background && touchesEdge && w * h >= width * height * .12;
    const id = i + 1;
    parts.push({ id, name: 'Layer ' + id, group: background ? BACKGROUND_DESIGN : 'Artwork objects',
      pixelSource: 'vela-sheet', ...bounds, image });
  }
  return parts;
}

export async function repairWhiteComposition(source, draft, { apiKey, model, edit, removeBackground, saveCutout, savedSheet }) {
  const { parts, bounds, foreground } = draft;
  const { width, height } = parts?.[0] ?? draft;
  const percent = (value, size) => Math.round(value * 100 / size);
  const area = (left, top, right, bottom) => `${percent(left, width)}–${percent(right, width)}% across and ${percent(top, height)}–${percent(bottom, height)}% down`;
  const prompt = foreground
    ? `Return ONE clean, rectangular background plate from the flat artwork, centered on pure white with a small white margin. Keep the original artboard proportions (${width} by ${height}). Preserve the original color boundaries, textures, patterns, angle of diagonal bands and positions of all edge ornaments. Remove only the complete foreground graphics in these source regions: ${foreground.map(p => area(p.left, p.top, p.left + p.width, p.top + p.height)).join('; ')}. Lift just their ink, outlines and shadows and continue the underlying pattern or color through those areas. Keep every other printed part at its original size and location. Do not add labels, markers, shadows or boxes.`
    : `Isolate ONE complete object from the flat artwork. The affected area is ${area(bounds.left, bounds.top, bounds.right, bounds.bottom)} in the original. Extract the whole object centered on pure white, with fully clear white margins. If it is a patterned border, keep its original diagonal outline, all sweeps and trim belonging to it, and the spacing between them. Preserve its scale proportions, angle, contours, colors, lettering and white details. Omit all unrelated artwork, the original base color, labels, shadows and boxes.`;
  const settings = { ...localOpenAiSettings('1:1', model, '2K'), background: 'opaque',
    ...(foreground && width / height >= 1 / 3 && width / height <= 3 && {
      size: localOpenAiUniversalSize({ width, height }, '2K'),
    }) };
  const buffer = savedSheet ?? (await edit({ apiKey, model, prompt, settings, sheetFormat: 'white-object-repair-v1',
    inputs: [{ image: source, mime: 'image/png', filename: 'artwork.png' }], timeoutMs: 180000 })).buffer;
  const opaque = await readSheet(buffer, true);
  let cutout;
  try { cutout = await removeBackground(buffer); }
  catch (cause) {
    const error = layerError('Background Remover could not process the replacement object. Retry background removal.', 502);
    error.cause = cause;
    throw error;
  }
  const { data: rgba, info } = await sharp(cutout, { limitInputPixels: size * size }).toColourspace('srgb')
    .raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 4 || info.width !== opaque.info.width || info.height !== opaque.info.height) throw incompleteCutout();
  await saveCutout?.(cutout, false);
  const cell = { left: 0, top: 0, width: info.width, height: info.height };
  const { tiles } = await readCutoutRegions([cell], opaque, { data: rgba, info }, { width, height,
    allowPlate: Boolean(foreground), plateOnly: Boolean(foreground) });
  const tile = tiles[0];
  if (foreground) {
    const placement = fullBackdropPlacement(tile, width, height);
    if (!placement || width * height * 2 + foreground.reduce((sum, object) => sum + object.width * object.height, 0) > MAX_LAYER_PIXELS) {
      throw registrationError();
    }
    const [plate] = await placeCutouts([tile], [placement], width, height);
    const lifted = foreground.map(object => ({ ...object, id: object.id + 1, name: 'Layer ' + (object.id + 1) }));
    let stack = [plate, ...lifted];
    await verifyBackdropSeparation(plate, foreground);
    try {
      await verifyComposition(source, stack, width, height, '#fff', true);
    } catch (error) {
      if (error.status !== 422) throw error;
      stack = await verifyGroupedBackdrop(source, plate, lifted);
      if (!stack) throw error;
    }
    await saveCutout?.(cutout, true);
    return backgroundPlateComposition(width, height, stack, true);
  }
  const card = { ...tile.cut, data: await cutoutRaster(tile).extract(tile.cut).raw().toBuffer() };
  const [base, object] = await sourceRegisteredCutouts(source, [card]) ?? [];
  if (!base || !object) throw registrationError();
  const overlap = Math.max(0, Math.min(bounds.right, object.left + object.width) - Math.max(bounds.left, object.left)) *
    Math.max(0, Math.min(bounds.bottom, object.top + object.height) - Math.max(bounds.top, object.top));
  if (overlap < object.width * object.height * .5 ||
      (parts.reduce((pixels, part) => pixels + part.width * part.height, 0) + object.width * object.height) > MAX_LAYER_PIXELS) {
    throw registrationError();
  }
  const id = Math.max(...parts.map(part => part.id)) + 1;
  const repaired = [...parts, { ...object, id, name: 'Layer ' + id }];
  await verifyComposition(source, compositionStack(repaired), width, height, '#fff', true);
  await saveCutout?.(cutout, true);
  return repaired;
}

export async function generateWhiteComposition(source, { apiKey, model, edit, removeBackground, savedCutout, saveCutout, saveRepairDraft, retryLayout = false }) {
  const settings = { ...localOpenAiSettings('1:1', model, '2K'), background: 'opaque',
    size: localOpenAiUniversalSize({ width: 3, height: 2 }, '2K') };
  const prompt = await whiteSheetPrompt(source, { maxPieces: maxPackedPieces, retryLayout });
  const { buffer } = await edit({ apiKey, model, prompt, sheetFormat: packedBackgroundRemovedSheetFormat,
    settings,
    inputs: [{ image: source, mime: 'image/png', filename: 'artwork.png' }], timeoutMs: 180000 });
  return readBackgroundRemovedComposition(source, buffer, { removeBackground, savedCutout, saveCutout, saveRepairDraft, packedLayout: true });
}
