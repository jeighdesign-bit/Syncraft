// VELA often leaves clean gutters a few pixels off its requested grid.
// Follow those gaps without drawing contours or clipping visible ink.
function gutters(projection, count) {
  const extent = projection.length;
  const radius = Math.floor(extent / count * .2);
  const result = [0];
  for (let i = 1; i < count; i++) {
    const expected = Math.round(extent * i / count);
    let nearest = null;
    for (let offset = 0; offset <= radius && nearest === null; offset++) {
      for (const position of [expected - offset, expected + offset]) {
        if (!projection[position] && !projection[position - 1]) { nearest = position; break; }
      }
    }
    if (nearest === null) return null;
    result.push(nearest);
  }
  return [...result, extent];
}

export function sheetRegions({ data, info: { width, height } }, count, alpha = 48) {
  const rows = new Uint32Array(height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (data[(y * width + x) * 4 + 3] >= alpha) rows[y]++;
  }
  const rowEdges = gutters(rows, count);
  if (!rowEdges) return null;
  const cells = [];
  for (let row = 0; row < count; row++) {
    const top = rowEdges[row], bottom = rowEdges[row + 1];
    const columns = new Uint32Array(width);
    for (let y = top; y < bottom; y++) for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] >= alpha) columns[x]++;
    }
    const columnEdges = gutters(columns, count);
    if (!columnEdges) return null;
    for (let column = 0; column < count; column++) {
      const left = columnEdges[column];
      cells.push({ left, top, width: columnEdges[column + 1] - left, height: bottom - top });
    }
  }
  return cells;
}

function splitAtWhitespace(projection, minGap, start = 0) {
  const edges = [start];
  let gapStart = -1, seenInk = false;
  for (const [i, count] of projection.entries()) {
    if (!count) {
      if (seenInk && gapStart < 0) gapStart = i;
      continue;
    }
    if (gapStart >= 0 && i - gapStart >= minGap) edges.push(start + Math.floor((i + gapStart) / 2));
    gapStart = -1;
    seenInk = true;
  }
  return seenInk ? [...edges, start + projection.length] : [];
}

// When the model leaves uneven rows, follow only broad, empty space in
// both the input sheet and the returned alpha. Keep tight gaps inside art.
export function packedSheetRegions({ data, info: { width, height } }, opaque, maxRegions, { compact = false } = {}) {
  const mask = new Uint8Array(width * height);
  for (let p = 0; p < mask.length; p++) {
    const i = p * 4;
    if ((data?.[i + 3] ?? 0) < 48 && Math.min(opaque[i], opaque[i + 1], opaque[i + 2]) >= 224) continue;
    mask[p] = 1;
  }
  const cells = [];
  const pending = [{ left: 0, top: 0, width, height }];
  // A tall graphic in one column can span two shorter pieces in another.
  // Recheck horizontal gutters within each column instead of treating those
  // shorter pieces as one object.
  while (pending.length) {
    const box = pending.pop(), rows = new Uint32Array(box.height), columns = new Uint32Array(box.width);
    for (let y = 0; y < box.height; y++) for (let x = 0; x < box.width; x++) {
      const ink = mask[(box.top + y) * width + box.left + x];
      rows[y] += ink;
      columns[x] += ink;
    }
    const rowGap = compact ? .008 : box.width < width * .65 ? .020 : .028;
    const rowEdges = splitAtWhitespace(rows, Math.max(4, Math.ceil(height * rowGap)), box.top);
    if (!rowEdges.length) continue;
    const columnEdges = splitAtWhitespace(columns, Math.max(4, Math.ceil(width * (compact ? .008 : .034))), box.left);
    if (rowEdges.length > 2) {
      for (let i = rowEdges.length - 1; i > 0; i--) pending.push({
        ...box, top: rowEdges[i - 1], height: rowEdges[i] - rowEdges[i - 1],
      });
    } else if (columnEdges.length > 2) {
      for (let i = columnEdges.length - 1; i > 0; i--) pending.push({
        ...box, left: columnEdges[i - 1], width: columnEdges[i] - columnEdges[i - 1],
      });
    } else cells.push(box);
    if (cells.length + pending.length > maxRegions) return null;
  }
  return cells.length >= 2 ? cells : null;
}
import sharp from 'sharp';
import { components } from './flatPatterns.mjs';


// Some valid sheets are staggered and have no straight gutter across the
// full canvas. Find groups on a small occupancy map, then retain the original
// provider pixels and alpha for each group at the full sheet resolution.
export async function clusteredSheetRegions({ data, info }, opaque, maxRegions) {
  const step = Math.max(1, Math.ceil(Math.max(info.width, info.height) / 720));
  const width = Math.ceil(info.width / step), height = Math.ceil(info.height / step);
  const ink = Buffer.alloc(width * height);
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    const p = (y * info.width + x) * 4;
    if (data[p + 3] < 64 && Math.min(opaque[p], opaque[p + 1], opaque[p + 2]) >= 218) continue;
    ink[Math.floor(y / step) * width + Math.floor(x / step)] = 255;
  }
  const expanded = await sharp(ink, { raw: { width, height, channels: 1 } })
    .blur(Math.max(.8, Math.min(width, height) * .003)).threshold(9).greyscale().raw().toBuffer();
  // Sharp can return slightly different nonzero values after greyscale
  // conversion. The component finder connects equal labels, so binarize
  // the full mask to keep expanded pixels joined to their original ink.
  for (let i = 0; i < ink.length; i++) expanded[i] = ink[i] || expanded[i] ? 1 : 0;
  const groups = components(expanded, width, height);
  if (!groups) return null;
  const support = new Uint32Array(groups.regions.length + 1);
  for (let i = 0; i < ink.length; i++) if (ink[i]) support[groups.map[i]]++;
  const minimum = Math.max(5, ink.length * .00006);
  const retained = groups.regions.filter(g => support[g.id] >= minimum);
  const discarded = groups.regions.reduce((n, g) => n + (support[g.id] < minimum ? support[g.id] : 0), 0);
  if (retained.length < 2 || retained.length > maxRegions || discarded > ink.length * .001) return null;
  const band = Math.max(1, Math.round(height * .04));
  retained.sort((a, b) => Math.floor(a.top / band) - Math.floor(b.top / band) || a.left - b.left);
  return retained.map(g => {
    const left = Math.max(0, (g.left - 1) * step), top = Math.max(0, (g.top - 1) * step);
    const right = Math.min(info.width, (g.right + 2) * step), bottom = Math.min(info.height, (g.bottom + 2) * step);
    return { left, top, width: right - left, height: bottom - top };
  });
}
