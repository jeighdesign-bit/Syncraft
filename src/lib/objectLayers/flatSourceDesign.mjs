import sharp from 'sharp';
import { readRaster } from './raster.mjs';
import { MAX_VELA_OBJECTS } from './review.mjs';
import { MAX_LAYER_PIXELS } from './sheetOutput.mjs';
import { recoverDesignMotifs } from './velaDecorations.mjs';
import { assembleDirectLayers, layerPalette } from './velaLayerMap.mjs';

const designSlots = layerPalette[0].colors.map((_, index) => index + 1);

// Registration is unnecessary here: the discovery image and the pixels used
// to cut the motifs both come from the already repaired, native-sized base.
export async function separateFlatSourceDesign(parts) {
  if (!parts?.length || parts.length > MAX_VELA_OBJECTS) return parts;
  const [base, ...existing] = parts;
  const { data, width, height } = await readRaster(base.image);
  const plate = Buffer.from(data);
  const owners = new Uint8Array(width * height);
  const available = MAX_VELA_OBJECTS - existing.length;
  const names = await recoverDesignMotifs(base.image, data, plate, owners, width, height, designSlots.slice(0, available));
  if (!names.size) return parts;

  let extracted;
  try {
    extracted = await assembleDirectLayers(base.image, data, plate, owners, width, height, names);
  } catch (error) {
    // Keep the existing usable composition if local estimates fail the
    // existing layer-quality or export-size checks.
    if (error.status === 422) return parts;
    throw error;
  }
  const [ground, ...motifs] = extracted;
  if (!motifs.length || motifs.length > available) return parts;
  const pixels = [...extracted, ...existing].reduce((sum, part) => sum + part.width * part.height, 0);
  if (pixels > MAX_LAYER_PIXELS) return parts;
  const { channels } = await sharp(ground.image).stats();
  const uniform = channels.every(channel => channel.min === channel.max) && channels.at(-1).min === 255;
  const root = { ...base, name: uniform ? 'Base color' : base.name, image: ground.image, visibleDesignCutouts: true };
  // A pre-separation detail image still contains these patterns.
  delete root.detailImage;
  let nextId = Math.max(...parts.map(part => part.id)) + 1;
  return [root, ...motifs.map(part => ({ ...part, id: nextId++ })), ...existing];
}
