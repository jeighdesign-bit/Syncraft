import { colorDistance, smoothBackdrop } from './edgeBackdrop.mjs';

export function pixelDifference(a, i, b, j) {
  return Math.max(Math.abs(a[i] - b[j]), Math.abs(a[i + 1] - b[j + 1]),
    Math.abs(a[i + 2] - b[j + 2]), Math.abs(a[i + 3] - b[j + 3]));
}

// Only infer a fill when every exposed pixel around and between the pieces is
// exactly the same color. Touching objects and textured backgrounds stay intact.
export function solidBackgroundFill(original, owners, width, height, region, owner) {
  const { left, top, right, bottom } = region;
  if (left < 2 || top < 2 || right + 2 >= width || bottom + 2 >= height) return null;
  const first = ((top - 2) * width + left - 2) * 4;
  const fill = original[first + 3] === 0 ? 0 : original.readUInt32LE(first);
  const alpha = fill >>> 24;
  if (alpha !== 0 && alpha !== 255) return null;

  let contrasting = 0;
  for (let y = top - 2; y <= bottom + 2; y++) {
    for (let x = left - 2; x <= right + 2; x++) {
      const p = y * width + x, i = p * 4;
      if (owners[p] === owner) {
        if (original[i + 3] && pixelDifference(original, i, original, first) > 24) contrasting++;
      } else if (owners[p] || (original[i + 3] === 0 ? 0 : original.readUInt32LE(i)) !== fill) {
        return null;
      }
    }
  }
  return contrasting >= region.count / 4 ? fill : null;
}

function difference(pixel, ground) {
  const alpha = pixel >>> 24, groundAlpha = ground >>> 24;
  if (!alpha || !groundAlpha) return Math.abs(alpha - groundAlpha);
  return Math.max(Math.abs(alpha - groundAlpha), colorDistance(pixel, ground));
}

// A plausible layer needs a visible source contour at the mask edge. A logo
// bounding box or a shifted silhouette can enclose plenty of contrasting ink
// without actually matching that ink. Verify both sides of its boundary.
function groundedContour(source, owners, width, height, region, owner, fixed, field) {
  const { left, right, top, bottom } = region;
  if (left < 1 || top < 1 || right + 1 >= width || bottom + 1 >= height) return false;
  let boundary = 0, anchored = 0, ink = 0;
  for (let y = top - 1; y <= bottom + 1; y++) for (let x = left - 1; x <= right + 1; x++) {
    const p = y * width + x, pixel = source.readUInt32LE(p * 4);
    const ground = fixed ?? field(x, y);
    if (ground < 0) return false;
    const distance = difference(pixel, ground);
    if (owners[p] !== owner) {
      // An occlusion or unexplained ink in the surrounding field makes the
      // inferred backdrop unsafe, including in open counters of lettering.
      if (owners[p] || distance > 8) return false;
      continue;
    }
    if ((ground >>> 24) && (pixel >>> 24) !== 255) return false;
    if (distance >= 24) ink++;
    if (owners[p - 1] === owner && owners[p + 1] === owner &&
        owners[p - width] === owner && owners[p + width] === owner) continue;
    boundary++;
    if (distance >= 12) anchored++;
  }
  return boundary >= 4 && anchored >= boundary * .85 && ink >= region.count * .5;
}

// Use only exposed source pixels to reconstruct the ground when VELA's
// generated plate is unreliable. Keep unverified objects on the original.
export function recoverRegisteredGround(original, plate, owners, width, height, regions) {
  let field;
  const verified = new Set();
  const minimum = Math.max(6, width * height * .000015);
  for (const [index, region] of regions.entries()) {
    const area = (region.right - region.left + 1) * (region.bottom - region.top + 1);
    if (region.count < minimum || region.count < area * .003) continue;
    const owner = index + 1;
    const fixed = solidBackgroundFill(original, owners, width, height, region, owner);
    if (fixed === null) field ??= smoothBackdrop(original, owners, width, height);
    if (!groundedContour(original, owners, width, height, region, owner, fixed, field)) continue;
    verified.add(owner);
    for (let y = region.top; y <= region.bottom; y++) for (let x = region.left; x <= region.right; x++) {
      const p = y * width + x;
      if (owners[p] !== owner) continue;
      const ground = fixed ?? field(x, y);
      // Within the field's own uncertainty, retain the original ground pixel.
      if (difference(original.readUInt32LE(p * 4), ground) <= (fixed === null ? 8 : 0)) owners[p] = 0;
      else plate.writeUInt32LE(ground, p * 4);
    }
  }
  return verified;
}
