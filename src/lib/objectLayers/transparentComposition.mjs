import sharp from 'sharp';
import { layerError } from './review.mjs';
import { plainBase } from './backgroundObjects.mjs';
import { MAX_LAYER_PIXELS } from './sheetOutput.mjs';

const size = 2048;
const maxGroups = 9;
const tags = [
  ['','#808080','Base color'], ['Background Design','#ff8000','Design element'],
  ['Graphics','#0080ff','Graphic'], ['Logos','#ffff00','Logo'], ['Team names','#8000ff','Team name'],
  ['Numbers','#00ff80','Number'], ['Text','#ff0080','Text'],
].map(([group,hex,name]) => ({group, hex, name, rgb: Buffer.from(hex.slice(1),'hex')}));
const opaqueError = 'VELA returned an opaque sheet. Its white artwork and paper cannot be separated reliably. Generate a new transparent sheet.';
const layoutError = () => layerError('VELA returned the sheet, but the objects could not be placed at their original positions. The original sheet is saved in the generation log.', 422);

function requireGroupedSheet(count) {
  if (count > maxGroups) {
    throw layerError('VELA split the artwork into too many pieces. Generate a new sheet with complete design groups.', 422);
  }
}

function gridCells(data, grid) {
  const cells = [];
  let ended = false;
  for (let i = 0; i < grid * grid; i++) {
    const col = i % grid, row = Math.floor(i / grid);
    const left = Math.floor(col * size / grid), top = Math.floor(row * size / grid);
    const width = Math.floor((col+1)*size/grid)-left, height = Math.floor((row+1)*size/grid)-top;
    let tag, last = -1;
    for (let y = 0; y < height * .12; y++) {
      const found = tags.find(t => [.12,.33,.5,.67,.88].every(f => {
        const k = ((top+y)*size + left + Math.floor(f*width))*4;
        return data[k+3] > 210 && t.rgb.every((v,c) => Math.abs(data[k+c]-v)<32);
      }));
      if (!found && tag) break;
      if (found) { if (tag && tag !== found) return null; tag = found; last = y; }
    }
    if (!tag && !i) return null;
    if (tag && (ended || (i === 0) !== (tag === tags[0]))) return null;
    if (!tag) ended = true;
    let x0 = width, y0 = height, x1 = -1, y1 = -1;
    // Leave a single guard pixel below the tag. All remaining nonzero alpha
    // belongs to this card, including detached dots and soft shadows.
    for (let y=tag ? last+2 : 0; y<height; y++) for (let x=0; x<width; x++) {
      if (!data[((top+y)*size+left+x)*4+3]) continue;
      if (!tag) return null;
      x0=Math.min(x0,x); x1=Math.max(x1,x); y0=Math.min(y0,y); y1=Math.max(y1,y);
    }
    if (!tag) continue;
    if (i && x1 < x0) return null;
    cells.push({ tag,left,top,width,height, box: x1<x0 ? null : {left:x0,top:y0,width:x1-x0+1,height:y1-y0+1} });
  }
  return cells.length >= 2 ? cells : null;
}

// Some responses pack the objects to fill each card instead of registering
// every card to the input canvas. Category strips still identify whole cards.
function packedHeaders(data, grid) {
  const pitch = size / grid;
  const headers = [];
  let ended = false;
  function matches(x, y, tag, minAlpha = 180) {
    const offset = (y * size + x) * 4;
    return data[offset + 3] >= minAlpha && tag.rgb.every((v, c) => Math.abs(data[offset + c] - v) < 55);
  }
  for (let row = 0; row < grid; row++) {
    for (let col = 0; col < grid; col++) {
      const left = Math.floor(col * pitch);
      const top = Math.floor(row * pitch);
      const right = Math.floor((col + 1) * pitch);
      const stripSamples = [.12, .16, .2, .24, .76, .8, .84, .88].map(f => Math.floor(left + pitch * f));
      const isStrip = (y, tag, minAlpha) => stripSamples.filter(x => matches(x, y, tag, minAlpha)).length >= 6;
      let header;
      for (let y = top; y < top + pitch * .18; y++) {
        const tag = tags.find(t => isStrip(y, t));
        if (!tag && header) break;
        if (!tag) continue;
        if (header && tag !== header.tag) break;
        if (!header) header = { row, col, tag, top: y };
        header.bottom = y + 1;
      }
      if (!header) {
        ended = true;
        // Refuse unlabelled artwork in an apparently unused cell.
        for (let y = top + 8; y < top + pitch - 8; y += 5) {
          for (let x = left + 8; x < left + pitch - 8; x += 5) {
            if (data[(y * size + x) * 4 + 3] > 90) return null;
          }
        }
        continue;
      }
      if (ended || (headers.length === 0) !== (header.tag === tags[0])) return null;
      // Ignore lettering printed on a category strip. The strip's ends are
      // still the card guides, and the lettering stays outside the cutout.
      const y = Math.floor((header.top + header.bottom) / 2);
      let x0 = left, x1 = right - 1;
      while (x0 < right && !matches(x0, y, header.tag)) x0++;
      while (x1 >= left && !matches(x1, y, header.tag)) x1--;
      if (x1 - x0 < pitch * .68 || x1 - x0 > pitch * 1.02) return null;
      while (header.top > top && isStrip(header.top - 1, header.tag, 32)) header.top--;
      while (header.bottom < top + pitch * .18 && isStrip(header.bottom, header.tag, 32)) header.bottom++;
      headers.push({ ...header, left: x0, right: x1 + 1 });
    }
  }
  return headers.length >= 2 ? headers : null;
}

// A sheet divider crosses the gutters and the entire row of cards. Only
// remove thin, sheet-wide marks close to a grid boundary.
function sheetDividers(data, grid) {
  const rows = [];
  function crossesSheet(y) {
    let hits = 0;
    for (let x = 16; x < size; x += 32) {
      if (data[(y * size + x) * 4 + 3] >= 24) hits++;
    }
    return hits >= 60;
  }
  for (let row = 1; row < grid; row++) {
    const edge = Math.floor(row * size / grid);
    for (let y = edge - 8; y <= edge + 8; y++) {
      if (!crossesSheet(y)) continue;
      const start = y;
      while (crossesSheet(y + 1) && y <= edge + 8) y++;
      if (y - start < 4 && !crossesSheet(start - 1) && !crossesSheet(y + 1)) {
        for (let line = start; line <= y; line++) rows.push(line);
      }
    }
  }
  return rows;
}

async function packedComposition(data, info, width, height, reason) {
  let grid = 2;
  let headers = packedHeaders(data, grid);
  while (!headers && grid < 6) headers = packedHeaders(data, ++grid);
  if (!headers) throw reason;
  requireGroupedSheet(headers.length);
  const dividers = sheetDividers(data, grid);
  const image = await sharp({ create: { width, height, channels: 4, background: '#00000000' } }).png().toBuffer();
  const parts = [{ id: 0, group: '', name: 'Canvas', image, width, height, top: 0, left: 0,
    sheetArrangement: true, completeObjects: true, visibleDesignCutouts: true, objectFrame: true }];
  const rows = new Map();
  for (const header of headers) rows.set(header.row, Math.min(rows.get(header.row) ?? size, header.top));
  const pitch = headers[1].left - headers[0].left;
  const scale = Math.min(1, width / size, height / size);
  const originX = Math.floor((width - size * scale) / 2);
  const sheetBottom = Math.min(size, rows.get(rows.size - 1) + pitch);
  const originY = Math.floor((height - sheetBottom * scale) / 2);
  const names = new Map();
  for (const header of headers) {
    const nextRow = rows.get(header.row + 1) ?? Math.min(size, header.top + pitch);
    const box = { left: header.left, top: header.bottom, width: header.right - header.left, height: nextRow - header.bottom };
    const pixels = await sharp(data, { raw: info }).extract(box).raw().toBuffer();
    for (const row of dividers) {
      if (row < box.top || row >= nextRow) continue;
      const start = (row - box.top) * box.width * 4;
      pixels.fill(0, start, start + box.width * 4);
    }
    if (!pixels.some((v, i) => i % 4 === 3 && v >= 30)) throw reason;
    if (header !== headers[0] && hasWhitePaper(pixels, box.width, box.height)) {
      throw layerError('VELA returned an opaque object card. Generate the objects with transparent surroundings.', 422);
    }
    const tile = sharp(pixels, { raw: { width: box.width, height: box.height, channels: 4 } });
    const partWidth = Math.max(1, Math.round(box.width * scale));
    const partHeight = Math.max(1, Math.round(box.height * scale));
    const count = (names.get(header.tag.name) || 0) + 1;
    names.set(header.tag.name, count);
    parts.push({ id: parts.length, group: header.tag.group, name: header.tag.name + (count > 1 ? ' ' + count : ''),
      width: partWidth, height: partHeight, left: originX + Math.round(box.left * scale),
      top: originY + Math.round(box.top * scale), pixelSource: 'vela-sheet',
      image: await tile.resize(partWidth, partHeight, { fit: 'fill' }).png().toBuffer() });
  }
  return parts;
}

function hasWhitePaper(pixels, width, height) {
  let left = width, right = -1, top = height, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (pixels[(y * width + x) * 4 + 3] < 210) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (right <= left || bottom <= top) return false;
  const corners = [[left, top], [left, bottom], [right, top], [right, bottom]];
  const whiteCorners = corners.filter(([x, y]) => {
    const i = (y * width + x) * 4;
    return Math.min(...pixels.subarray(i, i + 4)) > 240;
  });
  if (whiteCorners.length < 3) return false;
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) if (pixels[(y * width + x) * 4 + 3] < 210) return false;
  }
  return true;
}

export async function readTransparentComposition(source, sheet) {
  const input = sharp(sheet,{limitInputPixels:size*size});
  const meta = await input.metadata();
  if (meta.width!==size || meta.height!==size || meta.format!=='png') throw layoutError();
  if (!meta.hasAlpha || (await input.stats()).isOpaque) throw layerError(opaqueError,422);
  const { data,info } = await input.toColourspace('srgb').ensureAlpha().raw().toBuffer({resolveWithObject:true});
  const {width,height} = await sharp(source).metadata();
  try {
    return await registeredComposition(source, data, info, width, height);
  } catch (error) {
    if (error.message !== layoutError().message) throw error;
    return packedComposition(data, info, width, height, error);
  }
}

async function registeredComposition(source, data, info, width, height) {
  let cells;
  for(let grid=2;grid<=6 && !cells;grid++) cells=gridCells(data,grid);
  if (!cells) throw layoutError();
  requireGroupedSheet(cells.length);
  const first=cells[0], scale=.875*Math.min(first.width/width,first.height/height);
  const frame=first.box || {width:Math.max(1,Math.round(width*scale)),height:Math.max(1,Math.round(height*scale))};
  const ox=first.box?.left ?? Math.floor((first.width-frame.width)/2);
  const oy=first.box?.top ?? Math.floor((first.height-frame.height)/2);
  if (Math.abs(Math.log((frame.width/frame.height)/(width/height)))>.06) throw layoutError();
  const parts=[], overlays=[], names=new Map();
  const thumb=await sharp(source).resize({width:224,height:224,fit:'inside',withoutEnlargement:true}).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  let allocated=0;
  for(const [id,{tag,box,left,top}] of cells.entries()){
    if(box && (box.left<ox-1 || box.top<oy-1 || box.left+box.width>ox+frame.width+1 || box.top+box.height>oy+frame.height+1)) throw layoutError();
    const partLeft=id?Math.max(0,Math.round((box.left-ox)*width/frame.width)):0;
    const partTop=id?Math.max(0,Math.round((box.top-oy)*height/frame.height)):0;
    const partWidth=id?Math.max(1,Math.min(width-partLeft,Math.round(box.width*width/frame.width))):width;
    const partHeight=id?Math.max(1,Math.min(height-partTop,Math.round(box.height*height/frame.height))):height;
    allocated+=partWidth*partHeight;
    if(allocated>MAX_LAYER_PIXELS) throw layerError('The returned layers exceed the HD layer size limit.',413);
    const tile=box ? await sharp(data,{raw:info}).extract({...box,left:left+box.left,top:top+box.top}).raw().toBuffer() : Buffer.alloc(4);
    if(!id && !plainBase(tile)) throw layoutError();
    // A white opaque rectangle around a cutout is still paper, even if the
    // sheet gutters are transparent. Only the base may fill a whole card.
    if (id && hasWhitePaper(tile, box.width, box.height)) throw layerError('VELA returned an opaque object card. Generate the objects with transparent surroundings.',422);
    const tileImage=await sharp(tile,{raw:{width:box?.width??1,height:box?.height??1,channels:4}}).png().toBuffer();
    const image=await sharp(tileImage).resize(partWidth,partHeight,{fit:'fill',kernel:'linear'}).png().toBuffer();
    const count=(names.get(tag.name)||0)+1;
    names.set(tag.name,count);
    parts.push({id,name:count===1?tag.name:tag.name+' '+count,group:tag.group,left:partLeft,top:partTop,width:partWidth,height:partHeight,image,
      pixelSource:'vela-sheet',...(!id && {originalLayout:true,completeObjects:true,visibleDesignCutouts:true,wholeObjectsChecked:true,sourceDesignChecked:true,packedBackdropChecked:true,backgroundObjectsChecked:true})});
    const tx=Math.min(thumb.info.width-1,Math.round(partLeft*thumb.info.width/width)),ty=Math.min(thumb.info.height-1,Math.round(partTop*thumb.info.height/height));
    overlays.push({left:tx,top:ty,input:await sharp(tileImage).resize(Math.max(1,Math.min(thumb.info.width-tx,Math.round(partWidth*thumb.info.width/width))),Math.max(1,Math.min(thumb.info.height-ty,Math.round(partHeight*thumb.info.height/height))),{fit:'fill'}).png().toBuffer()});
  }
  const assembled=await sharp({create:{width:thumb.info.width,height:thumb.info.height,channels:4,background:'#00000000'}}).composite(overlays).raw().toBuffer();
  let diff=0;
  for(let k=0;k<assembled.length;k+=4){
    const a=assembled[k+3]/255,b=thumb.data[k+3]/255;
    diff+=Math.max(255*Math.abs(a-b),...Array.from({length:3},(_,c)=>Math.abs(a*assembled[k+c]-b*thumb.data[k+c])));
  }
  if(diff/(assembled.length/4)>26) throw layoutError();
  return parts;
}
