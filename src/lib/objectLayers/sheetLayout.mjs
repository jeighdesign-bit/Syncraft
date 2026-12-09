export const MAX_LAYER_PIXELS = 50_000_000;

export function sheetOutputScale({ engine, width, height, objects }) {
  if (engine !== 'vela' || objects?.[0]?.objectFrame || Math.max(width, height) > 2048) return 1;
  // Reserve space for the individual cutouts and any merged foreground pairs.
  const foreground = objects.filter(part => part.id !== 0);
  const cutoutPixels = foreground.reduce((sum, part) => sum + part.width * part.height, 0);
  const maxPixels = width * height * (1 + Math.floor(foreground.length / 2)) + cutoutPixels;
  return maxPixels * 4 <= MAX_LAYER_PIXELS ? 2 : 1;
}

export function sheetPartBounds({ id, left, top, width, height }, scale) {
  return { id, left: left * scale, top: top * scale, width: width * scale, height: height * scale };
}
