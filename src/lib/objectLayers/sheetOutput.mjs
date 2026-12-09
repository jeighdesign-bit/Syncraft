import sharp from 'sharp';
export { MAX_LAYER_PIXELS, sheetOutputScale, sheetPartBounds } from './sheetLayout.mjs';

export async function renderSheetImage(image, width, height, { visiblePanel = false } = {}) {
  const options = { fit: 'contain', background: '#00000000' };
  const smooth = sharp(image).resize(width, height, { ...options, kernel: sharp.kernel.linear });
  if (!visiblePanel) return smooth.png().toBuffer();

  // Adjacent panels share a native cut line. Interpolating both alpha masks
  // lets the base show through that line. Keep each output pixel on its side
  // while interpolating the original colors inside the silhouette.
  const [rgba, mask] = await Promise.all([
    smooth.ensureAlpha().raw().toBuffer(),
    sharp(image).resize(width, height, { ...options, kernel: sharp.kernel.nearest })
      .ensureAlpha().extractChannel('alpha').raw().toBuffer(),
  ]);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) rgba[i * 4 + 3] = mask[i];
    else rgba.writeUInt32LE(0, i * 4);
  }
  return sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
}
