// Both inputs are opaque, little-endian RGBA. Choose the smallest alpha that
// reproduces every observed channel when Photoshop rounds to 8-bit output.
export function surfaceInk(color, ground) {
  if ((color >>> 0) === (ground >>> 0)) return 0;
  let alpha = 0;
  for (let shift = 0; shift < 24; shift += 8) {
    const base = (ground >>> shift) & 255;
    const delta = ((color >>> shift) & 255) - base;
    if (!delta) continue;
    const range = delta > 0 ? 255 - base : base;
    // A difference of up to 127/255 still rounds to the target channel.
    alpha = Math.max(alpha, Math.ceil((Math.abs(delta) * 255 - 127) / range));
  }
  if (!alpha) return 0;
  let ink = alpha << 24;
  for (let shift = 0; shift < 24; shift += 8) {
    const base = (ground >>> shift) & 255;
    const delta = ((color >>> shift) & 255) - base;
    const channel = Math.round(base + delta * 255 / alpha);
    ink |= Math.max(0, Math.min(255, channel)) << shift;
  }
  return ink >>> 0;
}
