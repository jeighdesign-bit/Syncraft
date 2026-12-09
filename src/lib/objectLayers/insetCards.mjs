import sharp from 'sharp';
import { removeSheetMatte } from './sheetMatte.mjs';
import { MAX_LAYER_PIXELS } from './sheetOutput.mjs';
const rgbDistance = (a, i, b) => Math.max(Math.abs(a[i] - b[0]), Math.abs(a[i + 1] - b[1]), Math.abs(a[i + 2] - b[2]));
const raw = (data, width, height) => sharp(data, { raw: { width, height, channels: 4 } });
// Some VELA sheets put every object on a white card inside the colored grid.
// Require repeated white card edges; an isolated white badge keeps its white ink.
function hasWhitePaper(card) {
  const { data, width, height } = card;
  let opaque = 0, white = 0, samples = 0;
  for (let i = 0; i < 24; i++) {
    const x = Math.round(i * (width - 1) / 23), y = Math.round(i * (height - 1) / 23);
    for (const p of [x, (height - 1) * width + x, y * width, (y + 1) * width - 1]) {
      samples++;
      if (data[4 * p + 3] < 225) continue;
      opaque++;
      if (Math.min(...data.subarray(4 * p, 4 * p + 3)) >= 244) white++;
    }
  }
  return opaque >= samples * .8 && white >= samples * .33;
}

function removeCardPaper(card) {
  const { data, width, height } = card;
  const count = width * height, exterior = new Uint8Array(count), queue = new Int32Array(count);
  let end = 0;
  function visit(p) {
    if (exterior[p]) return;
    const k = p * 4;
    if (data[k+3] >= 16 && Math.min(data[k], data[k+1], data[k+2]) < 244) return;
    exterior[p] = 1;
    queue[end++] = p;
  }
  for (let x = 0; x < width; x++) { visit(x); visit(count - width + x); }
  for (let y = 0; y < height; y++) { visit(y * width); visit((y+1) * width - 1); }
  for (let i = 0; i < end; i++) {
    const p = queue[i], x = p % width;
    if (x) visit(p - 1);
    if (x + 1 < width) visit(p + 1);
    if (p >= width) visit(p - width);
    if (p + width < count) visit(p + width);
  }
  // White paper can be only a few RGB levels lighter than a printed white
  // sticker outline. Estimate the outline width around the colored ink before
  // clearing the paper, so compression noise cannot punch holes in the rim.
  if (['Text', 'Team names', 'Logos'].includes(card.group)) {
    const dist = new Float32Array(count);
    const limit = Math.max(2, Math.min(18, Math.round(Math.min(width, height) * .04)));
    const votes = new Uint32Array(limit + 1), total = new Uint32Array(limit + 1);
    for (let i = 0; i < count; i++) {
      const k = i * 4;
      dist[i] = data[k+3] > 200 && Math.min(data[k], data[k+1], data[k+2]) < 183 ? 0 : limit + 3;
    }
    for (const step of [1, -1]) {
      for (let i = step === 1 ? 0 : count-1; i >= 0 && i < count; i += step) {
        const x = i % width, side = i-step, row = i-step*width;
        const hasSide = step === 1 ? x > 0 : x+1 < width;
        if (hasSide) dist[i] = Math.min(dist[i], dist[side]+1);
        if (row < 0 || row >= count) continue;
        dist[i] = Math.min(dist[i], dist[row]+1);
        if (hasSide) dist[i] = Math.min(dist[i], dist[row-step]+Math.SQRT2);
        if (step === 1 ? x+1 < width : x > 0) dist[i] = Math.min(dist[i], dist[row+step]+Math.SQRT2);
      }
    }
    for (let i=0; i<count; i++) {
      const r=Math.round(dist[i]), k=i*4;
      if (r<2 || r>limit || data[k+3]<200) continue;
      total[r]++;
      if (Math.min(data[k],data[k+1],data[k+2]) < 249) votes[r]++;
    }
    let rim=0;
    for(let r=2; r<=limit && total[r]>12 && votes[r]/total[r]>.65; r++) rim=r;
    if (rim >= 3) {
      for(let i=0; i<count; i++) {
        const k=i*4;
        if(data[k+3] && Math.min(data[k],data[k+1],data[k+2]) >= 222) {
          data[k+3] = Math.round(data[k+3] * Math.max(0, Math.min(1, rim+1-dist[i])));
        }
      }
      return;
    }
  }
  // An enclosed white face or highlight belongs to the object.
  for (let i = 0; i < end; i++) data[queue[i] * 4 + 3] = 0;
}
async function trimCard(card) {
  const {width, height, data} = card;
  let left = width, top = height, right = -1, bottom = -1;
  for (let i = 0; i < width * height; i++) if (data[i * 4 + 3] > 48) {
    const x = i % width, y = Math.floor(i / width);
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  if (right < left || bottom < top) return null;
  const box = {left, top, width: right-left+1, height: bottom-top+1};
  return {...card, width: box.width, height: box.height,
    data: await raw(data, width, height).extract(box).raw().toBuffer()};
}
// Some sheets center each cutout in its own card rather than in a source-sized frame.
// Require a tagged first card and a consistent lattice, including the unused cells.
export async function readInsetCards(data, size, key, roles) {
  if (rgbDistance(data, 0, key) > 48)
    return null;
  const tags = roles.map(([group, name, hex]) => ({ group, name, rgb: Buffer.from(hex.slice(1), 'hex') }));
  for (let grid = 2; grid <= 6; grid++) {
    const step = size / grid, cards = [];
    let ended = false, valid = true;
    for (let i = 0; valid && i < grid * grid; i++) {
      const left = Math.round((i % grid) * step), top = Math.round(Math.floor(i / grid) * step);
      let role, end;
      for (let y = top; y < top + step * .13; y += 2) {
        const first = (y * size + left + Math.floor(step * .12)) * 4;
        const tag = tags.find(t => rgbDistance(data, first, t.rgb) <= 40);
        if (tag && [.26, .4, .54, .68, .82, .9].every(f => rgbDistance(data, (y * size + left + Math.floor(step * f)) * 4, tag.rgb) <= 40)) {
          if (role && role !== tag)
            break;
          role = tag;
          end = y;
        }
        else if (role)
          break;
      }
      if (!role) {
        ended = true;
        for (let y = .15; y < .97; y += .12)
          for (let x = .08; x < .95; x += .12) {
            if (rgbDistance(data, ((top + Math.floor(y * step)) * size + left + Math.floor(x * step)) * 4, key) > 65)
              valid = false;
          }
        continue;
      }
      if (ended || (i === 0) !== !role.group) {
        valid = false;
        break;
      }
      const pad = Math.ceil(step * .032), x = left + pad, y = end + 3;
      const width = Math.floor(step) - 2 * pad, height = top + Math.floor(step) - pad - y;
      const pixels = await raw(data, size, size).extract({ left: x, top: y, width, height }).raw().toBuffer();
      removeSheetMatte(pixels, width, key);
      let x0 = width, y0 = height, x1 = -1, y1 = -1;
      for (let p = 0; p < width * height; p++)
        if (pixels[p * 4 + 3] > 128 && rgbDistance(pixels, p * 4, key) > 75) {
          x0 = Math.min(x0, p % width);
          x1 = Math.max(x1, p % width);
          y0 = Math.min(y0, Math.floor(p / width));
          y1 = Math.max(y1, Math.floor(p / width));
        }
      if (x1 <= x0 || y1 <= y0) {
        valid = false;
        break;
      }
      const box = { left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
      cards.push({ ...role, width: box.width, height: box.height, data: await raw(pixels, width, height).extract(box).raw().toBuffer() });
    }
    if (valid && cards.length >= 2 && cards.length <= 33) {
      const artwork = cards.slice(1), paper = artwork.filter(hasWhitePaper);
      if (paper.length >= 2 && paper.length >= artwork.length * .75) {
        for (let i = 1; i < cards.length; i++) if (paper.includes(cards[i])) {
          removeCardPaper(cards[i]);
          cards[i] = await trimCard(cards[i]);
          if (!cards[i]) return null;
        }
      }
      return cards;
    }
  }
  return null;
}
// A centered card can contain multiple independent lines. Split only at clear
// gutters and require each complete line to register on the source.
async function splitLetteringCard(card) {
  if (!['Text', 'Team names'].includes(card.group)) return null;
  const { width, height, data } = card, spans = [];
  const gutter = Math.max(3, Math.ceil(height * .045));
  let first = -1, last = -1;
  for (let y = 0; y < height; y++) {
    let hasInk = false;
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 24) { hasInk = true; break; }
    }
    if (!hasInk) continue;
    if (last >= 0 && y - last > gutter) { spans.push([first, last]); first = -1; }
    if (first < 0) first = y;
    last = y;
  }
  if (first >= 0) spans.push([first, last]);
  if (spans.length < 2 || spans.some(([a, b]) => b - a < height * .12)) return null;
  const lines = await Promise.all(spans.map(([a, b]) => {
    const pixels = data.subarray(a * width * 4, (b + 1) * width * 4);
    return trimCard({ ...card, group: 'Text', name: 'Text', height: b - a + 1, data: pixels });
  }));
  return lines.every(line => line && line.width > width * .42 && line.width > line.height * 1.5) ? lines : null;
}
function mainInks(card) {
  const bins = new Map();
  for (let k = 0; k < card.data.length; k += 16) {
    const d = card.data;
    if (d[k + 3] < 210 || Math.min(d[k], d[k + 1], d[k + 2]) > 215)
      continue;
    const bin = (d[k] >> 5) * 64 + (d[k + 1] >> 5) * 8 + (d[k + 2] >> 5);
    const item = bins.get(bin) ?? { count: 0, color: [0, 0, 0] };
    for (let c = 0; c < 3; c++)
      item.color[c] += d[k + c];
    item.count++;
    bins.set(bin, item);
  }
  const inks = [];
  for (const item of [...bins.values()].sort((a, b) => b.count - a.count)) {
    const color = item.color.map(n => Math.round(n / item.count));
    if (inks.every(c => rgbDistance(c, 0, color) > 80))
      inks.push(color);
    if (inks.length === 3)
      break;
  }
  return inks;
}
function pigment(raster, color) {
  const mask = Buffer.alloc(raster.width * raster.height);
  for (let p = 0; p < mask.length; p++)
    if (raster.data[p * 4 + 3] > 160 && rgbDistance(raster.data, p * 4, color) < 34)
      mask[p] = 255;
  return mask;
}
function shape(width, points, box) {
  const n = 20, hist = new Float32Array(n * n);
  for (const p of points) {
    const x = Math.floor((p % width - box.left) * n / box.width), y = Math.floor((Math.floor(p / width) - box.top) * n / box.height);
    hist[y * n + x] += n * n / (box.width * box.height);
  }
  return hist;
}
function bounds(points, w) {
  let left = w, right = 0, top = Infinity, bottom = 0;
  for (const p of points) {
    const x = p % w, y = Math.floor(p / w);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}
function componentShapes(mask, dilated, width, height) {
  const queue = new Int32Array(mask.length), shapes = [];
  for (let k = 0; k < mask.length; k++) {
    if (!dilated[k])
      continue;
    let end = 1;
    queue[0] = k;
    dilated[k] = 0;
    const points = [];
    for (let head = 0; head < end; head++) {
      const p = queue[head];
      if (mask[p])
        points.push(p);
      for (const q of [p % width ? p - 1 : -1, p % width < width - 1 ? p + 1 : -1, p - width, p + width])
        if (q >= 0 && q < mask.length && dilated[q]) {
          queue[end++] = q;
          dilated[q] = 0;
        }
    }
    if (points.length < 45)
      continue;
    const box = bounds(points, width);
    if (box.width < 8 || box.height < 6)
      continue;
    shapes.push({ box, hist: shape(width, points, box) });
  }
  return shapes;
}
async function locate(card, reference) {
  const candidates = [];
  for (const color of mainInks(card)) {
    const mask = pigment(card, color), points = [];
    for (let i = 0; i < mask.length; i++)
      if (mask[i])
        points.push(i);
    if (points.length < card.width * card.height * .055)
      continue;
    const box = bounds(points, card.width), template = shape(card.width, points, box);
    if (box.width < card.width * .34 || box.height < card.height * .32)
      continue;
    const native = pigment(reference, color);
    for (const radius of [1, 3, 6, 10]) {
      const connected = await sharp(native, { raw: { width: reference.width, height: reference.height, channels: 1 } })
        .blur(radius).greyscale().threshold(14).raw().toBuffer();
      for (const { box: other, hist } of componentShapes(native, connected, reference.width, reference.height)) {
        const sx = other.width / box.width, sy = other.height / box.height;
        if (sx / sy < .6 || sx / sy > 1.65)
          continue;
        let dot = 0, total = 0;
        for (let i = 0; i < hist.length; i++) {
          const a = Math.min(1, template[i]), b = Math.min(1, hist[i]);
          dot += 2 * a * b;
          total += a * a + b * b;
        }
        const score = dot / total - .08 * Math.abs(Math.log(sx / sy));
        if (score < .78) continue;
        const x = Math.round(other.left - box.left * sx), y = Math.round(other.top - box.top * sy);
        const w = Math.round(card.width * sx), h = Math.round(card.height * sy);
        if (x < -2 || y < -2 || x + w > reference.width + 2 || y + h > reference.height + 2)
          continue;
        candidates.push({ x: Math.max(0, x), y: Math.max(0, y), w, h, score, color });
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  if (!best) return null;
  const ambiguous = candidates.some(other => best.score - other.score < .035 &&
    (Math.abs(other.x - best.x) > best.w / 2 || Math.abs(other.y - best.y) > best.h / 2));
  return ambiguous ? null : best;
}
async function inspectCardMatches(cards, raster) {
  const { data, info } = await raw(raster.data, raster.width, raster.height).resize({ width: 420, height: 600, fit: 'inside', withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true });
  const reference = { ...info, data }, matches = [];
  for (const card of cards.slice(1))
    matches.push(await locate(card, reference));
  return { matches, reference };
}
function cardAgreement(card, match, ref) {
  let checked = 0, agreed = 0;
  const rx = Math.max(1, Math.round(match.w * .035)), ry = Math.max(1, Math.round(match.h * .035));
  for (let y = 2; y < card.height; y += Math.max(1, Math.floor(card.height / 32)))
    for (let x = 2; x < card.width; x += Math.max(1, Math.floor(card.width / 32))) {
      const k = (y * card.width + x) * 4, color = card.data.subarray(k, k + 3);
      if (card.data[k + 3] < 230 || Math.min(...color) > 203)
        continue;
      const cx = Math.floor(match.x + (x + .5) * match.w / card.width), cy = Math.floor(match.y + (y + .5) * match.h / card.height);
      checked++;
      let supported = false;
      for (let yy = Math.max(0, cy - ry); yy <= Math.min(ref.height - 1, cy + ry) && !supported; yy++)
        for (let xx = Math.max(0, cx - rx); xx <= Math.min(ref.width - 1, cx + rx); xx++)
          if (rgbDistance(ref.data, (yy * ref.width + xx) * 4, color) < 42) {
            supported = true;
            break;
          }
      if (supported)
        agreed++;
    }
  return checked >= 16 && agreed / checked > .85;
}

export async function locateTransparentObject(card, reference) {
  const match = await locate(card, reference);
  return match && cardAgreement(card, match, reference) ? match : null;
}

// Use the source only for registration and restoring the exposed background.
// The movable object's colors and alpha belong to the generated card.
async function lift(card, match, reference, raster, plate, remaining) {
  const scaleX = raster.width / reference.width, scaleY = raster.height / reference.height;
  const boxWidth = match.w * scaleX, boxHeight = match.h * scaleY;
  const margin = .08, left = Math.max(0, Math.floor((match.x - margin * match.w) * scaleX)), top = Math.max(0, Math.floor((match.y - margin * match.h) * scaleY));
  const width = Math.min(raster.width - left, Math.ceil((match.x + match.w * (1 + margin)) * scaleX) - left);
  const height = Math.min(raster.height - top, Math.ceil((match.y + match.h * (1 + margin)) * scaleY) - top);
  const n = width * height;
  if (n > remaining || width < 2 || height < 2)
    return null;
  const tones = new Map();
  for (let y = 0; y < height; y += Math.max(1, Math.floor(height / 60)))
    for (let x = 0; x < width; x += Math.max(1, Math.floor(width / 60))) {
      const k = ((top + y) * raster.width + left + x) * 4;
      const bin = (plate[k] >> 5) * 64 + (plate[k + 1] >> 5) * 8 + (plate[k + 2] >> 5);
      const item = tones.get(bin) ?? { n: 0, sum: [0, 0, 0] };
      for (let c = 0; c < 3; c++)
        item.sum[c] += plate[k + c];
      item.n++;
      tones.set(bin, item);
    }
  const common = [...tones.values()].sort((a, b) => b.n - a.n)[0];
  const tone = common.sum.map(sum => Math.round(sum / common.n));
  // A local substrate is required to lift an object cleanly. A run of color on
  // a larger patterned border is insufficient evidence for its endpoints.
  if (common.n < [...tones.values()].reduce((sum, a) => sum + a.n, 0) * .32 || rgbDistance(tone, 0, match.color) < 65)
    return null;
  let border = 0, clean = 0;
  for (let i = 0; i < 100; i++) {
    for (const [x, y] of [[i / 100, 0], [i / 100, .999], [0, i / 100], [.999, i / 100]]) {
      border++;
      if (rgbDistance(plate, ((top + Math.floor(y * height)) * raster.width + left + Math.floor(x * width)) * 4, tone) < 36)
        clean++;
    }
  }
  const isolated = clean / border > .965;
  const res = await raw(card.data, card.width, card.height).resize(40, 40, { fit: 'fill' }).raw().toBuffer();
  const palettes = [];
  for (let y = 0; y < 40; y++)
    for (let x = 0; x < 40; x++) {
      const colors = new Map();
      for (let yy = Math.max(0, y - 3); yy <= Math.min(39, y + 3); yy++)
        for (let xx = Math.max(0, x - 3); xx <= Math.min(39, x + 3); xx++) {
          const k = (yy * 40 + xx) * 4, c = res.subarray(k, k + 3);
          if (res[k + 3] < 180 || Math.min(...c) > 218)
            continue;
          colors.set((c[0] >> 5) * 64 + (c[1] >> 5) * 8 + (c[2] >> 5), c);
        }
      palettes.push([...colors.values()]);
    }
  const mask = Buffer.alloc(n);
  let marked = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const p = y * width + x, k = ((top + y) * raster.width + left + x) * 4;
      const u = Math.min(39, Math.max(0, Math.floor((left + x - match.x * scaleX) * 40 / boxWidth)));
      const v = Math.min(39, Math.max(0, Math.floor((top + y - match.y * scaleY) * 40 / boxHeight)));
      const nearby = palettes[v * 40 + u];
      if (plate[k + 3] > 180 && rgbDistance(plate, k, tone) > 35 && (isolated || nearby.some(c => rgbDistance(plate, k, c) <= 49) || rgbDistance(plate, k, match.color) < 34 && u > 0 && u < 39 && v > 0 && v < 39)) {
        mask[p] = 255;
        marked++;
      }
    }
  if (marked < n * .045 || marked > n * .92)
    return null;
  // Include the antialiased edge and attached light outline. Fill underneath from the nearest exposed native print.
  const reach = Math.min(40, Math.max(2, Math.round(Math.min(width, height) * .045)));
  const expanded = await sharp(mask, { raw: { width, height, channels: 1 } }).blur(reach / 2).greyscale().threshold(8).raw().toBuffer();
  // Interpolate only from nearby exposed substrate. Edge or lettering colors
  // leaking into this field would leave imprints when the object is moved.
  const cols = Math.ceil(width / 32), rows = Math.ceil(height / 32), field = Buffer.alloc(cols * rows * 4);
  for (let cy = 0; cy < rows; cy++)
    for (let cx = 0; cx < cols; cx++) {
      let count = 0;
      const sum = [0, 0, 0];
      for (let y = Math.max(0, cy * 32 - 20); y < Math.min(height, (cy + 1) * 32 + 20); y += 3)
        for (let x = Math.max(0, cx * 32 - 20); x < Math.min(width, (cx + 1) * 32 + 20); x += 3) {
          const k = ((top + y) * raster.width + left + x) * 4;
          if (expanded[y * width + x] || rgbDistance(plate, k, tone) > 24)
            continue;
          count++;
          for (let c = 0; c < 3; c++)
            sum[c] += plate[k + c];
        }
      const k = (cy * cols + cx) * 4;
      for (let c = 0; c < 3; c++)
        field[k + c] = count ? Math.round(sum[c] / count) : tone[c];
      field[k + 3] = 255;
    }
  const ground = await raw(field, cols, rows).resize(width, height, { fit: 'fill', kernel: 'linear' }).raw().toBuffer();
  for (let p = 0; p < n; p++)
    if (expanded[p]) {
      const x = p % width, y = Math.floor(p / width), k = ((top + y) * raster.width + left + x) * 4;
      const at = p * 4;
      if (rgbDistance(plate, k, ground.subarray(at, at + 3)) < 3)
        continue;
      if (!isolated && !mask[p] && rgbDistance(plate, k, tone) > 50 && Math.min(plate[k], plate[k + 1], plate[k + 2]) < 200)
        continue;
      plate.writeUInt32LE(ground.readUInt32LE(at), k);
    }
  const objectLeft = Math.round(match.x * scaleX), objectTop = Math.round(match.y * scaleY);
  const objectWidth = Math.max(1, Math.round(boxWidth)), objectHeight = Math.max(1, Math.round(boxHeight));
  const visibleWidth = Math.min(objectWidth, raster.width - objectLeft);
  const visibleHeight = Math.min(objectHeight, raster.height - objectTop);
  const image = await raw(card.data, card.width, card.height)
    .resize(objectWidth, objectHeight, { fit: 'fill' })
    .extract({ left: 0, top: 0, width: visibleWidth, height: visibleHeight }).png().toBuffer();
  return { group: card.group, name: card.name, left: objectLeft, top: objectTop,
    width: visibleWidth, height: visibleHeight, pixelSource: 'vela-sheet', image };
}
export async function registerInsetCards(cards, raster) {
  if (!cards)
    return null;
  const inspected = await inspectCardMatches(cards, raster);
  const reference = inspected.reference, matches = [], expandedCards = [cards[0]];
  for (let i = 1; i < cards.length; i++) {
    const lines = await splitLetteringCard(cards[i]);
    if (lines) {
      const positions = await Promise.all(lines.map(line => locate(line, reference)));
      if (positions.every((pos, j) => pos && cardAgreement(lines[j], pos, reference))) {
        expandedCards.push(...lines);
        matches.push(...positions);
        continue;
      }
    }
    expandedCards.push(cards[i]);
    matches.push(inspected.matches[i-1]);
  }
  cards = expandedCards;
  const plate = Buffer.from(raster.data), parts = [];
  let remaining = MAX_LAYER_PIXELS - 2 * raster.width * raster.height;
  const accepted = [];
  for (let i = matches.length - 1; i >= 0; i--) {
    const m = matches[i], card = cards[i + 1];
    if (!m || m.score < .78 || !cardAgreement(card, m, reference))
      continue;
    // A narrow diagonal on its own is not a unique positional reference.
    if (m.w * m.h < 80 || m.w * m.h > reference.width * reference.height * .35)
      continue;
    const horizontalEdge = m.x <= 1 || m.x + m.w >= reference.width;
    const verticalEdge = m.y <= 1 || m.y + m.h >= reference.height;
    if ((horizontalEdge || verticalEdge) && !(horizontalEdge && verticalEdge && m.score > .90)) continue;
    if (accepted.some(a => rgbDistance(m.color, 0, a.color) < 40 && Math.abs(a.x - m.x) < m.w * .1 && Math.abs(a.y - m.y) < m.h * .1 && Math.abs(a.w - m.w) < m.w * .2 && Math.abs(a.h - m.h) < m.h * .2))
      continue;
    const part = await lift(card, m, reference, raster, plate, remaining);
    if (part) {
      accepted.push(m);
      remaining -= part.width * part.height;
      parts.unshift(part);
    }
  }
  if (!parts.length)
    return null;
  const { width, height } = raster;
  const first = cards[0];
  const center = 4 * (Math.floor(first.height / 2) * first.width + Math.floor(first.width / 2));
  const baseColor = first.data.subarray(center, center + 4);
  if (baseColor[3] !== 255)
    return null;
  for (let k = 0; k < cards[0].data.length; k += 64)
    if (cards[0].data[k + 3] > 200 && rgbDistance(cards[0].data, k, baseColor) > 28)
      return null;
  const base = Buffer.alloc(width * height * 4, baseColor);
  // Light-colored ink enclosed in a printed motif stays with that motif.
  const paper = new Uint8Array(width * height);
  const queue = new Int32Array(paper.length);
  let exposed = 0;
  for (let k = 0; k < plate.length; k += 4) {
    if (plate[k + 3] !== 255)
      return null;
    paper[k / 4] = rgbDistance(plate, k, baseColor) < 24;
  }
  function visit(p) {
    if (!paper[p]) return;
    paper[p] = 0;
    queue[exposed++] = p;
  }
  for (let x = 0; x < width; x++) { visit(x); visit((height - 1) * width + x); }
  for (let y = 0; y < height; y++) { visit(y * width); visit((y + 1) * width - 1); }
  for (let i = 0; i < exposed; i++) {
    const p = queue[i], x = p % width;
    plate[p * 4 + 3] = 0;
    if (x) visit(p - 1);
    if (x + 1 < width) visit(p + 1);
    if (p >= width) visit(p - width);
    if (p + width < paper.length) visit(p + width);
  }
  if (exposed < width * height * .08)
    return null;
  const retained = cards.length - 1 - parts.length;
  const names = new Map();
  return [{ id: 0, name: 'Base color', group: '', left: 0, top: 0, width, height, originalLayout: true, completeObjects: true,
      packedBackdropChecked: true, backgroundObjectsChecked: true, wholeObjectsChecked: true, sourceDesignChecked: true,
      visibleDesignCutouts: true, retainedObjectCount: retained, image: await raw(base, width, height).png().toBuffer() },
    { id: 1, name: 'Remaining background artwork', group: 'Background Design', left: 0, top: 0, width, height, image: await raw(plate, width, height).png().toBuffer() },
    ...parts.map((part, i) => {
      const count = (names.get(part.name) || 0) + 1;
      names.set(part.name, count);
      return { ...part, id: i + 2, name: count > 1 ? part.name + ' ' + count : part.name };
    })];
}
