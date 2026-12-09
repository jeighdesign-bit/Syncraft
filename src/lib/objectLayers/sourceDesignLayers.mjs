import sharp from 'sharp';
import { BACKGROUND_DESIGN, MAX_PIXELS, MAX_VELA_OBJECTS } from './review.mjs';
import { MAX_LAYER_PIXELS } from './sheetOutput.mjs';
function distance(a, b) {
  return Math.max(Math.abs((a & 255) - (b & 255)), Math.abs((a >>> 8 & 255) - (b >>> 8 & 255)), Math.abs((a >>> 16 & 255) - (b >>> 16 & 255)));
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
function median(values) {
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)];
}

// Estimate actual RGB from the most populated neighborhood, rather than using
// a quantized bin center as the final editable background color.
function fieldColor(pixels, w, h, y0, y1, include = () => true) {
  const bins = new Map(),
    step = Math.max(1, Math.round(Math.max(w, h) / 420));
  for (let y = Math.floor(h * y0); y < h * y1; y += step) {
    for (let x = Math.floor(w * .20); x < w * .80; x += step) {
      const c = pixels[y * w + x];
      if (!include(c)) continue;
      const bin = c & 0xf0f0f0;
      const s = bins.get(bin) ?? [0, 0, 0, 0];
      s[0]++;
      s[1] += c & 255;
      s[2] += c >>> 8 & 255;
      s[3] += c >>> 16 & 255;
      bins.set(bin, s);
    }
  }
  const s = [...bins.values()].sort((a, b) => b[0] - a[0])[0];
  if (!s) return null;
  const channel = total => Math.round(total / s[0]);
  return (0xff000000 | channel(s[1]) | channel(s[2]) << 8 | channel(s[3]) << 16) >>> 0;
}

function fitDivider(pixels, w, h, upper, lower, accent) {
  const isAccent = c => distance(c, accent) < 78 && distance(c, accent) < .8 * Math.min(distance(c, upper), distance(c, lower));
  const samples = [];
  const start = Math.ceil(w * .17),
    end = Math.floor(w * .83);
  for (let x = start; x <= end; x += Math.max(1, Math.floor(w / 100))) {
    const ys = [];
    for (let y = Math.floor(h * .20); y < h * .78; y += Math.max(1, Math.floor(h / 500))) if (isAccent(pixels[y * w + x])) ys.push(y);
    if (ys.length >= 2 && ys.at(-1) - ys[0] < h * .12) samples.push([x, median(ys)]);
  }
  if (samples.length < Math.min(35, (end - start) * .7)) return null;
  const n = samples.length;
  const meanX = samples.reduce((s, p) => s + p[0], 0) / n,
    meanY = samples.reduce((s, p) => s + p[1], 0) / n;
  let cross = 0,
    squared = 0;
  for (const [x, y] of samples) {
    cross += (x - meanX) * (y - meanY);
    squared += (x - meanX) ** 2;
  }
  const slope = cross / squared,
    at = x => meanY + slope * (x - meanX);
  const coherent = samples.filter(([x, y]) => Math.abs(y - at(x)) < .035 * h).length;
  if (coherent < n * .85 || Math.min(at(0), at(w - 1)) < h * .22 || Math.max(at(0), at(w - 1)) > h * .78) return null;
  return {
    at,
    isAccent,
    slope
  };
}

function frameGeometry(pixels, w, h, upper, lower, divider) {
  const left = new Int32Array(h),
    right = new Int32Array(h);
  function trace(side, edges) {
    const idx = x => side ? w - 1 - x : x;
    const cross = divider.at(idx(w * .075)),
      gap = Math.round(h * .052 + Math.abs(divider.slope) * w * .07);
    const top = clamp(Math.floor(cross - gap), 1, h - 2),
      bottom = clamp(Math.ceil(cross + gap), top + 1, h - 1);
    for (let y = 0; y < h; y++) {
      if (y >= top && y <= bottom) continue;
      const limit = Math.floor(w * (y < h * .23 ? .5 : .20));
      const light = y < top;
      let last = -1;
      for (let x = 0; x < limit; x++) {
        const c = pixels[y * w + idx(x)];
        if (light ? distance(c, upper) > 55 : distance(c, upper) < 75 || divider.isAccent(c)) last = x;
      }
      edges[y] = last + 1;
    }
    // At the crossing, the border and the coloured divider touch. Continue
    // the measured border on both sides through this short occlusion.
    const before = median(Array.from(edges.slice(Math.max(0, top - 7), top)));
    const after = median(Array.from(edges.slice(bottom + 1, Math.min(h, bottom + 9))));
    for (let y = top; y <= bottom; y++) edges[y] = Math.round(before + (after - before) * (y - top) / (bottom - top));
    // Near the lower field a rail can be the *same ink* as the ground. The
    // adjacent trim is visible over neighboring rows and reveals its extent.
    const span = Math.max(1, Math.round(h * .004)),
      copy = edges.slice();
    for (let y = bottom + 1; y < h; y++) {
      const widths = Array.from(copy.slice(Math.max(bottom + 1, y - span), Math.min(h, y + span + 1))).sort((a, b) => a - b);
      edges[y] = Math.max(copy[y], widths[Math.floor(widths.length * .74)]) + 1;
    }
    const narrow = median(Array.from(edges.slice(Math.floor(.27 * h), Math.floor(.37 * h))));
    const lowerWidth = median(Array.from(edges.slice(Math.floor(.75 * h), Math.floor(.92 * h))));
    const crown = median(Array.from(edges.slice(0, Math.max(1, Math.floor(.035 * h)))));
    if (narrow < w * .017 || narrow > w * .16 || lowerWidth < w * .028 || lowerWidth > w * .20 || crown < Math.max(w * .24, narrow * 2)) return null;
    const neckRun = Math.max(3, Math.round(h * .025));
    let seam = -1,
      run = 0;
    for (let y = Math.floor(h * .06); y < h * .44; y++) {
      run = edges[y] <= narrow + Math.max(2, w * .008) ? run + 1 : 0;
      if (run >= neckRun) {
        seam = y - run + 1;
        break;
      }
    }
    return seam > 0 ? seam : null;
  }
  const seamLeft = trace(0, left),
    seamRight = trace(1, right);
  if (!seamLeft || !seamRight || Math.abs(seamLeft - seamRight) > h * .15) return null;
  // Repeated side ornaments often mirror each other. Where a diagonal band
  // joins one side, follow the opposite edge only after confirming symmetry
  // elsewhere in the artwork.
  const gaps = [];
  for (let y = Math.max(seamLeft, seamRight); y < h; y += 6) {
    if ([0, w - 1].every(x => Math.abs(y - divider.at(x)) > h * .13)) gaps.push(Math.abs(left[y] - right[y]));
  }
  if (gaps.length && median(gaps) < Math.max(2, w * .008)) {
    const borderWidth = new Int32Array(h);
    const start = Math.max(seamLeft, seamRight);
    for (let y = start; y < h; y++) {
      const lClean = Math.abs(y - divider.at(w * .09)) > h * .09;
      const rClean = Math.abs(y - divider.at(w * .91)) > h * .09;
      borderWidth[y] = lClean && rClean ? Math.max(left[y], right[y]) : lClean ? left[y] : rClean ? right[y] : Math.min(left[y], right[y]);
    }
    // Continue the dark substrate across gaps between bright diamonds, where
    // identical dark inks on the rail and the lower field hide its boundary.
    const radius = Math.max(4, Math.ceil(h * .032));
    for (let y = start; y < h; y++) {
      let extent = borderWidth[y];
      if (y > h * .45) for (let r = Math.max(start, y - radius); r <= Math.min(h - 1, y + radius); r++) {
        extent = Math.max(extent, borderWidth[r] - .13 * Math.abs(r - y));
      }
      const crossing = Math.min(Math.abs(y - divider.at(w * .09)), Math.abs(y - divider.at(w * .91))) < h * .13;
      const antialias = crossing ? Math.max(1, Math.ceil(w * .003)) : 0;
      left[y] = right[y] = Math.round(extent) + antialias;
    }
  }
  return {
    left,
    right,
    seamLeft,
    seamRight
  };
}

function bandProfile(pixels, w, h, frame, divider) {
  const top = new Int32Array(w),
    bottom = new Int32Array(w);
  for (let x = 0; x < w; x++) {
    let start = h,
      end = -1,
      count = 0,
      occluded = false;
    const at = divider.at(x),
      span = Math.ceil(.06 * h);
    for (let y = Math.max(0, Math.floor(at - span)); y < Math.min(h, at + span); y++) {
      if (x < frame.left[y] + 3 || x >= w - frame.right[y] - 3) {
        occluded = true;
        continue;
      }
      if (!divider.isAccent(pixels[y * w + x])) continue;
      start = Math.min(start, y);
      end = y;
      count++;
    }
    if (!occluded && count >= 2 && count >= (end - start + 1) * .58 && end - start < h * .105) {
      top[x] = start;
      bottom[x] = end;
    }
  }
  const first = top.findIndex(v => v > 0),
    last = top.findLastIndex(v => v > 0);
  if (first < 0 || first > w * .24 || last < w * .76) return null;
  let previous = first;
  for (let x = 0; x < w; x++) {
    if (top[x]) {
      previous = x;
      continue;
    }
    let next = x + 1;
    while (next < w && !top[next]) next++;
    const stop = next < w ? next : last;
    for (let xx = x; xx < next; xx++) {
      let anchor = Math.abs(xx - previous) < Math.abs(xx - stop) ? previous : stop;
      if (xx < first) anchor = Math.min(last, 2 * first - xx);
      if (xx > last) anchor = Math.max(first, 2 * last - xx);
      if (!top[anchor]) anchor = xx < first ? first : last;
      const dy = Math.round((xx - anchor) * divider.slope);
      top[xx] = top[anchor] + dy;
      bottom[xx] = bottom[anchor] + dy;
    }
    x = next - 1;
  }
  return {
    top,
    bottom
  };
}

const panelNames = [
  'Upper patterned panel', 'Lower patterned panel', 'Diagonal accent',
  'Left upper ornament', 'Right upper ornament', 'Left side border', 'Right side border',
];

function panelAt(x, y, color, frame, band, divider, upper, lower, width, height) {
  if (x < frame.left[y] && x < Math.ceil(width / 2)) return y < frame.seamLeft ? 3 : 5;
  if (x >= width - frame.right[y]) return y < frame.seamRight ? 4 : 6;

  // At a rail crossing the profile only tells us where to look for the
  // divider. Each jagged tip must have visible accent ink to travel with it.
  const middle = (band.top[x] + band.bottom[x]) / 2;
  if (Math.abs(y - divider.at(x)) < height * .10) {
    if (divider.isAccent(color)) return 2;
    if (distance(color, upper) <= 38) return 0;
    if (distance(color, lower) <= 70) return 1;
    if (y >= band.top[x] - 2 && y <= band.bottom[x] + 2) return 2;
  }
  return y < middle ? 0 : 1;
}

async function visiblePanels(parts, pixels, width, height, upper, lower, frame, band, divider) {
  const owners = new Uint8Array(pixels.length);
  let upperInk = 0, lowerInk = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = y * width + x, color = pixels[p];
    const label = panelAt(x, y, color, frame, band, divider, upper, lower, width, height);
    owners[p] = label + 1;
    if (label === 0 && distance(color, upper) > 10) upperInk++;
    if (label === 1 && distance(color, lower) > 18) lowerInk++;
  }
  // Keep the repaired ground continuous beneath foreground marks. Punching
  // their alpha into the panel would make a crest-shaped hole when it moves.

  // A pixel has one owner. Keep the original colors and linework of each
  // exposed panel together, and crop every layer to its visible samples.
  const boxes = panelNames.map(name => ({ name, left: width, top: height, right: -1, bottom: -1 }));
  if (upperInk < pixels.length * .003) boxes[0].name = 'Upper panel';
  if (lowerInk < pixels.length * .003) boxes[1].name = 'Lower panel';
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const owner = owners[y * width + x];
    if (!owner) continue;
    const box = boxes[owner - 1];
    box.left = Math.min(x, box.left); box.right = Math.max(x, box.right);
    box.top = Math.min(y, box.top); box.bottom = Math.max(y, box.bottom);
  }
  if (boxes.some(box => box.right < box.left || box.bottom < box.top)) return null;
  const layers = boxes.map(({ right, bottom, ...box }) => ({
    ...box, width: right - box.left + 1, height: bottom - box.top + 1,
  }));
  const allocation = [...parts, ...layers].reduce((total, part) => total + part.width * part.height, 0);
  if (allocation > MAX_LAYER_PIXELS) return null;
  const images = layers.map(layer => new Uint32Array(layer.width * layer.height));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = y * width + x, owner = owners[p];
    if (!owner) continue;
    const layer = layers[owner - 1];
    images[owner - 1][(y - layer.top) * layer.width + x - layer.left] = pixels[p];
  }
  const firstId = Math.max(...parts.map(part => part.id)) + 1;
  for (const [index, layer] of layers.entries()) {
    layer.id = firstId + index;
    layer.group = BACKGROUND_DESIGN;
    layer.visiblePanel = true;
    layer.image = await sharp(Buffer.from(images[index].buffer), {
      raw: { width: layer.width, height: layer.height, channels: 4 },
    }).png().toBuffer();
  }
  return layers;
}

// Detect a dual-field framed print through independent evidence of both grounds,
// a cross-canvas accent, two side rails and a crown. Other compositions stay
// with their normal separation path instead of acquiring artificial regions.
export async function separateSourceDesign(parts) {
  const base = parts?.[0];
  if (!base?.image || base.left !== 0 || base.top !== 0 || base.width < 96 || base.height < 96) return parts;
  if (parts.some(p => p.group === BACKGROUND_DESIGN) || parts.length + panelNames.length > MAX_VELA_OBJECTS + 1) return parts;
  const {
    width: w,
    height: h
  } = base;
  if (w * h > MAX_PIXELS) return parts;
  const {
    data,
    info
  } = await sharp(base.image, {
    limitInputPixels: MAX_PIXELS
  }).toColourspace('srgb').ensureAlpha().raw().toBuffer({
    resolveWithObject: true
  });
  if (info.width !== w || info.height !== h) return parts;
  const pixels = new Uint32Array(data.buffer, data.byteOffset, w * h);
  for (const c of pixels) if (c >>> 24 !== 255) return parts;
  const upper = fieldColor(pixels, w, h, .22, .38),
    lower = fieldColor(pixels, w, h, .73, .91);
  if (distance(upper, lower) < 100) return parts;
  const accent = fieldColor(pixels, w, h, .24, .76, c => distance(c, upper) > 75 && distance(c, lower) > 85);
  if (!accent) return parts;
  const divider = fitDivider(pixels, w, h, upper, lower, accent);
  if (!divider) return parts;
  const frame = frameGeometry(pixels, w, h, upper, lower, divider);
  if (!frame) return parts;
  const band = bandProfile(pixels, w, h, frame, divider);
  if (!band) return parts;
  const layers = await visiblePanels(parts, pixels, w, h, upper, lower, frame, band, divider);
  if (!layers) return parts;
  const solid = await sharp({
    create: { width: w, height: h, channels: 4, background: {
      r: upper & 255, g: upper >>> 8 & 255, b: upper >>> 16 & 255, alpha: 1,
    } },
  }).png().toBuffer();
  const { detailImage, ...basePart } = base;
  return [{ ...basePart, name: 'Base color', image: solid, visibleDesignCutouts: true }, ...layers, ...parts.slice(1)];
}
