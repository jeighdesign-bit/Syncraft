import sharp from 'sharp';
import { sheetLayout } from '../../src/lib/objectLayers/velaSheet.mjs';
import { layerPalette } from '../../src/lib/objectLayers/velaLayerMap.mjs';
import { BACKGROUND_DESIGN } from '../../src/lib/objectLayers/review.mjs';

export async function sheetFixture({ includeDesign = false, missDesign = false, backgroundOnly = false,
  retainedGroups = [], onlyGroups, flat = false } = {}) {
  const width = 200, height = 250;
  const svg = (w, h, content) => sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '">' + content + '</svg>')).png().toBuffer();
  const stripe = '<path d="M0 195L200 38v21L0 217Z" fill="#08b6db"/>';
  const background = await svg(width, height, '<rect width="200" height="250" fill="#102053"/>' + (flat ? '' : stripe));
  const specs = [
    ['RAYS', 'Team names', 20, 10, 95, 20], ['18', 'Numbers', 50, 75, 44, 40],
    ['Club crest', 'Logos', 82, 96, 32, 32], ['Davao', 'Text', 20, 190, 54, 15], ['Ball', 'Graphics', 140, 50, 32, 32],
  ];
  const originals = [];
  for (const [i, [name, group, left, top, w, h]] of (backgroundOnly ? [] : specs).entries()) {
    if (onlyGroups && !onlyGroups.includes(group)) continue;
    const drawing = i === 1 ? '<path fill="white" fill-rule="evenodd" d="M0 0h10v40H0z M15 0h29v40H15z M22 7v9h15V7z M22 23v10h15V23z"/>' :
      '<rect width="' + w + '" height="' + h + '" rx="4" fill="' + ['#ffee20','','#ee3322','#ffffee','#23aadd'][i] + '"/>';
    originals.push({ id:i + 1, name, group, left, top, width:w, height:h, image:await svg(w,h,drawing) });
  }
  if (includeDesign) {
    const scene = await svg(85, 55, '<path fill="#eee8cf" d="M38 38l3-25h9l4 25z"/><path fill="#c95c47" d="M37 13l9-9 8 9z"/><path fill="#24598e" d="M0 36q18-10 37 0t48 0v19H0z"/><path fill="#ddeef0" d="M2 42q14-11 27-2-15-4-27 2z"/>');
    originals.unshift({ name:'Lighthouse and waves', group:BACKGROUND_DESIGN, left:100, top:160, width:85, height:55, image:scene });
    originals.forEach((part, i) => { part.id = i + 1; });
  }
  const source = await sharp(background).composite(originals.map(o=>({ left:o.left,top:o.top,input:o.image }))).png().toBuffer();
  const items = originals.map(({image,...item})=>item);
  async function edit({inputs, settings}) {
    if (inputs.length !== 2 || settings.n !== 1) throw Error('Expected one direct VELA edit');
    const {plate, map} = sheetLayout(width, height);
    const shapes = [];
    for (const item of originals) {
      if (missDesign && item.group === BACKGROUND_DESIGN) continue;
      const color = layerPalette.find(role => role.group === item.group).colors[0];
      const alpha = await sharp(item.image).extractChannel('alpha').raw().toBuffer();
      const input = await sharp({create:{width:item.width,height:item.height,channels:3,background:color}})
        .joinChannel(alpha, {raw:{width:item.width,height:item.height,channels:1}}).png().toBuffer();
      shapes.push({left:item.left,top:item.top,input});
    }
    const masks = await sharp({create:{width,height,channels:3,background:'#000'}}).composite(shapes).png().toBuffer();
    const panels = [];
    const retained = originals.filter(item => retainedGroups.includes(item.group));
    const plateImage = await sharp(background).composite(retained.map(o => ({ left: o.left, top: o.top, input: o.image }))).png().toBuffer();
    for (const [rect,image] of [[plate,plateImage],[map,masks]]) {
      panels.push({left:rect.left,top:rect.top,input:await sharp(image).resize(rect.width,rect.height,{fit:'fill',kernel:'nearest'}).png().toBuffer()});
    }
    return {buffer:await sharp({create:{width:2048,height:2048,channels:3,background:'#808080'}}).composite(panels).png().toBuffer()};
  }
  return {source,background,width,height,items,edit};
}
