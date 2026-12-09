// Shift hue toward the chosen ink while retaining the source luminance and alpha.
// Compress the chroma near black and white so shadows and highlights stay in gamut.
export function tintChroma(hex) {
  if (!hex) return null;
  const rgb = [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16));
  const luma = rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
  const delta = rgb.map(value => value - luma);
  return { delta, high: Math.max(...delta), low: -Math.min(...delta) };
}

export function tintPixel(data, pos, { delta, high, low }) {
  const luma = data[pos] * .2126 + data[pos + 1] * .7152 + data[pos + 2] * .0722;
  const saturation = Math.min(1, high > 0 ? (255 - luma) / high : 1, low > 0 ? luma / low : 1);
  for (let k = 0; k < 3; k++) data[pos + k] = Math.round(luma + delta[k] * saturation);
}
