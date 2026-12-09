import sharp from 'sharp';

export async function sheetPreview(source, parts, width, height) {
  const scale = Math.min(1, 1024 / Math.max(width, height));
  const size = n => Math.max(1, Math.round(n * scale));
  const encode = async (buffer,w,h) => 'data:image/png;base64,' +
    (await sharp(buffer).resize(w, h, { fit: 'fill' }).png().toBuffer()).toString('base64');
  const result = [];
  for (const part of parts) {
    const left = Math.round(part.left * scale), top = Math.round(part.top * scale);
    const w = Math.max(1, Math.round((part.left + part.width) * scale) - left);
    const h = Math.max(1, Math.round((part.top + part.height) * scale) - top);
    result.push({ id: part.id, left, top, width: w, height: h, url: await encode(part.image, w, h) });
  }
  return { width: size(width), height: size(height), color: await encode(source,size(width),size(height)), parts: result };
}
