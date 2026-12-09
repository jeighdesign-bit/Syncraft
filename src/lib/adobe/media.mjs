const unit = value => Number.isFinite(value) && value >= 0 && value <= 1;

export function cropPixels(region, width, height) {
  const { left, top, right, bottom } = region || {};
  if (![left, top, right, bottom].every(unit) || right <= left || bottom <= top) return null;
  const x = Math.floor(left * width);
  const y = Math.floor(top * height);
  const w = Math.min(width, Math.ceil(right * width)) - x;
  const h = Math.min(height, Math.ceil(bottom * height)) - y;
  return w >= 2 && h >= 2 ? { left: x, top: y, width: w, height: h } : null;
}

export function eraseMask(strokes, width, height) {
  if (!Array.isArray(strokes) || !strokes.length || strokes.length > 40) return null;
  const shapes = [];
  let remaining = 1600;
  for (const stroke of strokes) {
    if (!stroke || !unit(stroke.size) || stroke.size <= 0 || stroke.size > 0.2
      || !Array.isArray(stroke.points) || !stroke.points.length || stroke.points.length > remaining) return null;
    remaining -= stroke.points.length;
    if (!stroke.points.every(point => Array.isArray(point) && point.length === 2 && point.every(unit))) return null;
    const positions = stroke.points.map(([x, y]) => [Math.round(x * width), Math.round(y * height)]);
    const [x, y] = positions[0];
    const diameter = Math.max(1, Math.round(stroke.size * Math.min(width, height)));
    shapes.push(positions.length === 1
      ? '<circle cx="' + x + '" cy="' + y + '" r="' + diameter / 2 + '"/>'
      : '<polyline points="' + positions.map(p => p.join(',')).join(' ')
        + '" fill="none" stroke="black" stroke-linecap="round" stroke-linejoin="round" stroke-width="' + diameter + '"/>');
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '">'
    + shapes.join('') + '</svg>';
}
