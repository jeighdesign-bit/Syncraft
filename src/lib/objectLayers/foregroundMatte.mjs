import { edgeCoverage, unmatteInk } from './layerEdges.mjs';
import { colorDistance } from './edgeBackdrop.mjs';

// Mark only low-confidence pixels reachable from the crop edge. A matching
// color inside a closed emblem is not evidence that it belongs to the ground.
function flood(mask, queue, width, start, label) {
  const size = mask.length;
  let end = 0;
  function visit(p) {
    if (mask[p] !== 1) return;
    mask[p] = label;
    queue[end++] = p;
  }
  visit(start);
  for (let i = 0; i < end; i++) {
    const p = queue[i], x = p % width;
    if (x) visit(p - 1);
    if (x + 1 < width) visit(p + 1);
    if (p >= width) visit(p - width);
    if (p + width < size) visit(p + width);
  }
  return end;
}

function markExterior(mask, queue, width) {
  for (let x = 0; x < width; x++) {
    flood(mask, queue, width, x, 2);
    flood(mask, queue, width, mask.length - width + x, 2);
  }
  for (let p = width; p < mask.length - width; p += width) {
    flood(mask, queue, width, p, 2);
    flood(mask, queue, width, p + width - 1, 2);
  }
}

export function matchingGroundMask(ink, source, plate, left, top, width, stride) {
  const size = ink.length / 4, mask = new Uint8Array(size);
  const offset = p => ((top + Math.floor(p / width)) * stride + left + p % width) * 4;
  for (let p = 0; p < size; p++) {
    const at = offset(p);
    const agrees = Math.abs(source[at + 3] - plate[at + 3]) <= 3 &&
      Math.max(Math.abs(source[at] - plate[at]), Math.abs(source[at + 1] - plate[at + 1]),
        Math.abs(source[at + 2] - plate[at + 2])) <= 4;
    if (ink[p * 4 + 3] < 16 || agrees) mask[p] = 1;
  }
  const queue = new Int32Array(size);
  markExterior(mask, queue, width);
  // A texture can also continue through an enclosed letter counter. An exact
  // match to several tones of the clean plate is evidence beyond a shared
  // flat ink color. Measure only points actually covered by the generated ink.
  for (let start = 0; start < size; start++) {
    if (mask[start] !== 1) continue;
    const end = flood(mask, queue, width, start, 3);
    let count = 0;
    const sums = [0, 0, 0], above = [0, 0, 0], below = [0, 0, 0];
    for (let i = 0; i < end; i++) {
      const p = queue[i];
      if (ink[p * 4 + 3] < 160) continue;
      const at = offset(p);
      for (let c = 0; c < 3; c++) sums[c] += plate[at + c];
      count++;
    }
    if (count < 12) continue;
    const mean = sums.map(sum => sum / count);
    for (let i = 0; i < end; i++) {
      const p = queue[i];
      if (ink[p * 4 + 3] < 160) continue;
      const at = offset(p);
      for (let c = 0; c < 3; c++) {
        if (plate[at + c] > mean[c] + 6) above[c]++;
        if (plate[at + c] < mean[c] - 6) below[c]++;
      }
    }
    if (above.some((n, c) => Math.min(n, below[c]) >= count * .1)) {
      for (let i = 0; i < end; i++) mask[queue[i]] = 2;
    }
  }
  // The caller needs only the accepted background, not traversal labels.
  for (let p = 0; p < size; p++) mask[p] = Number(mask[p] === 2);
  return mask;
}

// At the boundary of a recovered print, estimate coverage using the colors
// of the actual neighboring stroke and cloth. Copying the mixed RGB value
// into a partial-alpha pixel leaves a cloth-colored rim on a new background.
export function cleanRecoveredEdges(ink, source, under, base, left, top, width, stride) {
  const originalInk = Buffer.from(ink), height = ink.length / 4 / width;
  for (let y = 2; y < height - 2; y++) for (let x = 2; x < width - 2; x++) {
    const k = (y * width + x) * 4;
    if (!originalInk[k + 3]) continue;
    const at = ((top + y) * stride + left + x) * 4;
    const color = source.readUInt32LE(at), ground = under.readUInt32LE(at);
    const delta = colorDistance(color, ground);
    if (delta > 165) continue;
    let touchesGround = false;
    for (let dy = -2; dy <= 2 && !touchesGround; dy++) for (let dx = -2; dx <= 2; dx++) {
      if (originalInk[k + (dy * width + dx) * 4 + 3] >= 16) continue;
      if (colorDistance(source.readUInt32LE(at + (dy * stride + dx) * 4), ground) <= 16) { touchesGround = true; break; }
    }
    if (!touchesGround) continue;
    let bestError = Infinity, coverage = 1, pigment = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const pos = k + (dy * width + dx) * 4, neighbor = at + (dy * stride + dx) * 4;
      const candidate = source.readUInt32LE(neighbor);
      if (originalInk[pos + 3] < 235 || colorDistance(candidate, ground) < Math.max(delta + 24, 55)) continue;
      const alpha = edgeCoverage(color, ground, candidate, 15);
      if (alpha === null) continue;
      let error = 0;
      for (let c = 0; c < 3; c++) {
        error += (source[at + c] - under[at + c] - alpha * (source[neighbor + c] - under[at + c])) ** 2;
      }
      if (error < bestError) { bestError = error; coverage = alpha; pigment = candidate; }
    }
    if (coverage < .98) {
      const rgba = delta > 32 ? unmatteInk(color, ground, coverage)
        : ((pigment & 0xffffff) | Math.round(coverage * 255) << 24) >>> 0;
      ink.writeUInt32LE(rgba, k);
      base.writeUInt32LE(ground, at);
    } else if (delta <= 12) {
      ink.writeUInt32LE(0, k);
      base.writeUInt32LE(color, at);
    }
  }
}

// Color keying can remove a pale printed face along with the jersey. Restore
// an enclosed region only when its source pixels show a consistent color
// shift from the independently estimated surface beneath it. A letter counter
// or open ring showing that same surface must remain transparent.
export function restorePrintedInteriors(ink, source, under, base, left, top, width, stride, foreign, generatedFace) {
  const size = ink.length / 4, mask = new Uint8Array(size), queue = new Int32Array(size);
  for (let p = 0; p < size; p++) if (ink[p * 4 + 3] < 160) mask[p] = 1;
  markExterior(mask, queue, width);
  // A thin anti-aliased outline can close below full opacity. Use that outline
  // to establish the outside, then include mixed ink on the inside of it.
  for (let p = width + 1; p < size - width - 1; p++) {
    if (mask[p] || ink[p * 4 + 3] >= 248 || p % width === 0 || p % width === width - 1) continue;
    if (mask[p - 1] !== 2 && mask[p + 1] !== 2 && mask[p - width] !== 2 && mask[p + width] !== 2) mask[p] = 1;
  }
  const offset = p => ((top + Math.floor(p / width)) * stride + left + p % width) * 4;
  for (let start = 0; start < size; start++) {
    if (mask[start] !== 1) continue;
    const end = flood(mask, queue, width, start, 3), votes = [0, 0, 0, 0, 0, 0];
    if (foreign && queue.subarray(0, end).some(p => foreign[p])) continue;
    let clear = 0;
    for (let i = 0; i < end; i++) if (ink[queue[i] * 4 + 3] < 16) clear++;
    const sampleAlpha = clear >= 8 ? 15 : 96;
    let count = 0;
    for (let i = 0; i < end; i++) {
      const p = queue[i], at = offset(p);
      // Anti-aliased rims alone cannot establish the color of a face.
      if (ink[p * 4 + 3] > sampleAlpha || source[at + 3] !== 255 || under[at + 3] !== 255) continue;
      count++;
      for (let c = 0; c < 3; c++) {
        const delta = source[at + c] - under[at + c];
        if (delta >= 10) votes[c]++;
        if (delta <= -10) votes[c + 3]++;
      }
    }
    const printedFace = generatedFace && queue.subarray(0, end).every(p => generatedFace[p] > 245);
    if (count < 4 || (!printedFace && Math.max(...votes) < count * .78)) continue;
    for (let i = 0; i < end; i++) {
      const p = queue[i], at = offset(p);
      ink.writeUInt32LE(source.readUInt32LE(at), p * 4);
      base.writeUInt32LE(under.readUInt32LE(at), at);
    }
  }
}
