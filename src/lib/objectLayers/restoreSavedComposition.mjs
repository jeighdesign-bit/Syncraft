import sharp from 'sharp';
import { composeNativeGround } from './photoshop.mjs';
import { MAX_LAYER_PIXELS, renderSheetImage } from './sheetOutput.mjs';

const comparisonEdge = 384;

async function comparisonRaster(image, width, height) {
  return sharp(image).resize(width, height, { fit: 'fill' }).toColourspace('srgb').ensureAlpha().raw().toBuffer();
}

function matchesReference(reference, candidate, width, height, maxAverage, maxChanged) {
  const blockWidth = 8;
  const columns = Math.ceil(width / blockWidth);
  const blocks = new Uint8Array(columns * Math.ceil(height / blockWidth));
  let difference = 0, changed = 0;
  for (let p = 0; p < width * height; p++) {
    const i = p * 4;
    const alpha = reference[i + 3] / 255, otherAlpha = candidate[i + 3] / 255;
    let delta = Math.abs(reference[i + 3] - candidate[i + 3]);
    for (let c = 0; c < 3; c++) delta = Math.max(delta, Math.abs(reference[i + c] * alpha - candidate[i + c] * otherAlpha));
    difference += delta;
    if (delta < 48) continue;
    changed++;
    const x = p % width, y = Math.floor(p / width);
    const area = Math.floor(y / blockWidth) * columns + Math.floor(x / blockWidth);
    const blockPixels = Math.min(blockWidth, width - x + x % blockWidth) * Math.min(blockWidth, height - y + y % blockWidth);
    if (++blocks[area] > Math.max(4, blockPixels * .3)) return false;
  }
  return difference <= maxAverage * width * height && changed <= maxChanged * width * height;
}

export async function restoreSavedComposition(store, projectId, job, source) {
  const { width, height } = await sharp(source).metadata();
  for (const previous of await store.list(projectId)) {
    const base = previous.objects[0];
    if (previous.id === job.id || previous.state !== 'ready' || previous.engine !== 'vela' ||
        !base?.originalLayout || base.sourceRegistered || base.recoveredFromSavedComposition || previous.objects.length < 2 ||
        base.left !== 0 || base.top !== 0 || base.width !== previous.width || base.height !== previous.height) continue;
    if (Math.abs(Math.log((previous.width / previous.height) / (width / height))) > .004) continue;

    // Compare at a sampling resolution both inputs can support. Upsampling
    // the smaller reference would treat interpolation at ink edges as a change.
    const scale = Math.min(1, comparisonEdge / Math.max(width, height), previous.width / width, previous.height / height);
    const previewWidth = Math.max(1, Math.round(width * scale)), previewHeight = Math.max(1, Math.round(height * scale));
    if (scale < 1 && Math.min(previewWidth, previewHeight) < 48) continue;
    const [reference, priorSource] = await Promise.all([source, await store.source(projectId, previous.id)]
      .map(image => comparisonRaster(image, previewWidth, previewHeight)));
    if (!matchesReference(reference, priorSource, previewWidth, previewHeight, 7, .004)) continue;

    const scaleX = width / previous.width, scaleY = height / previous.height;
    const labels = new Map(previous.review.filter(row => row.ids.length === 1).map(row => [row.ids[0], row.name]));
    const bounds = previous.objects.map(part => {
      const left = Math.round(part.left * scaleX), top = Math.round(part.top * scaleY);
      return { left, top, width: Math.max(1, Math.round((part.left + part.width) * scaleX) - left),
        height: Math.max(1, Math.round((part.top + part.height) * scaleY) - top) };
    });
    if (bounds.reduce((sum, part) => sum + part.width * part.height, 0) > MAX_LAYER_PIXELS) continue;

    const assets = await store.assets(projectId, previous.id, scaleX > 1 || scaleY > 1);
    if (assets.job.revision !== previous.revision) continue;
    const restored = [];
    for (const [index, part] of assets.parts.entries()) {
      const resized = bounds[index];
      const image = await renderSheetImage(part.image, resized.width, resized.height, part);
      restored.push({ ...part, ...resized, image, name: labels.get(part.id) ?? part.name });
    }
    const composed = await comparisonRaster(await composeNativeGround(restored), previewWidth, previewHeight);
    if (!matchesReference(reference, composed, previewWidth, previewHeight, 10, .012)) continue;

    const [root, ...layers] = restored;
    // Keep the current job's generation log and use the saved layer labels.
    // Geometry, visibility, and colors come from the verified original stack.
    return [{ ...root, recoveredFromSavedComposition: true, packedBackdropChecked: true, visibleDesignCutouts: true,
      backgroundObjectsChecked: true, wholeObjectsChecked: true,
      generationSourceJob: undefined, visibleDesignVersion: undefined }, ...layers];
  }
  return null;
}
