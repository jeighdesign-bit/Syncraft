import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { initializeCanvas, readPsd } from 'ag-psd';
import { removeSheetMatte } from '../src/lib/objectLayers/sheetMatte.mjs';
import { sheetFixture } from './helpers/velaSheetFixture.mjs';
import { regenerateSheet } from '../src/lib/objectLayers/velaSheet.mjs';
import { requestVelaImage } from '../src/lib/localOpenAiExtraction.mjs';
import { openJobStore } from '../src/lib/objectLayers/store.mjs';
import { sheetPreview } from '../src/lib/objectLayers/sheetAssets.mjs';
import { readRaster } from '../src/lib/objectLayers/raster.mjs';
import { buildSheetPsd, buildUpscaledSheetPsd } from '../src/lib/objectLayers/photoshop.mjs';
import { sheetOutputScale } from '../src/lib/objectLayers/sheetOutput.mjs';
import { assembleDirectLayers } from '../src/lib/objectLayers/velaLayerMap.mjs';
import { BACKGROUND_DESIGN, backgroundDesignRows, initialReview, moveLayerRows } from '../src/lib/objectLayers/review.mjs';

initializeCanvas(() => { throw Error('Expected pixel data'); }, (width,height) => ({ width,height,data:new Uint8ClampedArray(width*height*4) }));
const model = 'gpt-image-2.6-sunburst';

test('embedded dots and their antialiased edges move as one printed sweep', async () => {
  const w = 64, h = 48, owners = new Uint8Array(w * h);
  const base = Buffer.alloc(w * h * 4);
  const blue = [12, 25, 93, 255], cyan = [5, 190, 230, 255], white = [255, 255, 255, 255];
  for (let i = 0; i < w * h; i++) base.set(blue, i * 4);
  const original = Buffer.from(base);
  for (let y = 10; y < 34; y++) for (let x = 4; x < 60; x++) {
    const p = y * w + x;
    const dot = y >= 20 && y <= 22 && ((x >= 17 && x <= 19) || (x >= 34 && x <= 36) || (x >= 46 && x <= 48));
    const edge = y >= 19 && y <= 23 && x >= 16 && x <= 20;
    owners[p] = dot ? 1 : 2;
    original.set(dot || (x === 10 && y === 25) ? white : edge ? [115, 219, 241, 255] : cyan, p * 4);
  }
  const raster = { width: w, height: h, data: original };
  const image = await sharp(original, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
  const names = new Map([[2, 'Accent sweep']]);
  const parts = await assembleDirectLayers(image, original, base, owners, w, h, names);
  const rows = initialReview(parts);
  const composite = async review => Buffer.from(readPsd(await buildSheetPsd({ raster, parts, objects: parts, review }), { useImageData: true }).imageData.data);
  assert.deepEqual(await composite(rows), original);
  assert.deepEqual((await readRaster(parts[0].image)).data, base);
  assert.deepEqual(parts.slice(1).map(part => part.name), ['Accent sweep']);
  const hidden = await composite(rows.map(row => row.group === BACKGROUND_DESIGN ? { ...row, hidden: true } : row));
  assert.deepEqual(hidden, base);
  const moved = await composite(rows.map(row => row.group === BACKGROUND_DESIGN ? { ...row, y: 14 } : row));
  const rgbaAt = (x, y) => [...moved.subarray((y * w + x) * 4, (y * w + x + 1) * 4)];
  assert.deepEqual(rgbaAt(18, 20), blue);
  assert.deepEqual(rgbaAt(18, 34), white);
  assert.deepEqual(rgbaAt(16, 34), [115, 219, 241, 255]);
  assert.deepEqual(rgbaAt(10, 39), white);
});

test('one sheet groups a coherent scene under the foreground and preserves its PSD folder and position', async () => {
  const f = await sheetFixture({ includeDesign: true });
  const parts = await regenerateSheet(f.source, { model, edit: f.edit });
  const rows = initialReview(parts);
  const members = backgroundDesignRows(rows);
  assert.deepEqual(members.map(r => r.name), ['Accent sweep (center)', 'Design motif']);
  const moved = moveLayerRows(rows, { id: parts[1].id, x: 12, y: -9 }, members);
  assert.deepEqual(moved[0], rows[0]);
  assert.deepEqual([moved[1].x, moved[1].y], [12,-9]);
  assert.deepEqual([moved[2].x, moved[2].y], [12,-9]);
  assert.deepEqual(moved.slice(3), rows.slice(3));
  const individual = moveLayerRows(rows, { id: parts[1].id, x: 12, y: -9 }, []);
  assert.deepEqual(individual[0], rows[0]);
  assert.deepEqual(individual[2], rows[2]);
  const psd = readPsd(await buildSheetPsd({ raster: await readRaster(f.source), parts, objects: parts, review: moved }), { useImageData:true });
  const folder = psd.children.find(layer => layer.name === BACKGROUND_DESIGN);
  assert.deepEqual(folder.children.map(layer => [layer.name, layer.left, layer.top]), [
    ['Accent sweep (center)', parts[1].left + 12, parts[1].top - 9],
    ['Design motif', 112, 155],
  ]);
  assert.equal(folder.opened, false);
  const base = psd.children.find(layer => layer.name === 'Base artwork');
  assert.deepEqual([base.left, base.top], [0, 0]);
  assert.equal(psd.children.find(l => l.name === 'Team names').children[0].name, 'Team name');
});

test('an unisolated optional scene stays in the base with its original pixels', async () => {
  const f = await sheetFixture({ includeDesign:true, missDesign:true });
  const parts = await regenerateSheet(f.source, { model, edit:f.edit });
  assert.equal(parts.length, 6);
  assert.equal(parts[0].group, '');
  const rect = { left:100, top:160, width:85, height:55 };
  const crop = b => sharp(b).extract(rect).raw().toBuffer();
  assert.deepEqual(await crop(parts[0].image), await crop(f.source));
});

test('one graphic left on a patterned background does not discard the other editable PSD layers', async () => {
  const fixture = await sheetFixture({ retainedGroups: ['Graphics'] });
  let requests = 0;
  const parts = await regenerateSheet(fixture.source, {
    model, edit: args => { requests++; return fixture.edit(args); },
  });
  assert.equal(requests, 1);
  assert.deepEqual(parts.map(part => part.group), ['', 'Team names', 'Numbers', 'Logos', 'Text']);
  assert.equal(parts[0].retainedObjectCount, 1);
  const graphic = { left: 140, top: 50, width: 32, height: 32 };
  const crop = input => sharp(input).extract(graphic).raw().toBuffer();
  assert.deepEqual(await crop(parts[0].image), await crop(fixture.source));
  const raster = await readRaster(fixture.source);
  const file = await buildSheetPsd({ raster, parts, objects: parts, review: initialReview(parts) });
  const psd = readPsd(file, { useImageData: true });
  assert.deepEqual(Buffer.from(psd.imageData.data), raster.data);
  assert.equal(psd.children.find(folder => folder.name === 'Numbers').children[0].name, 'Jersey number');
});

test('a number left on a flat background can move without leaving a duplicate behind', async () => {
  const fixture = await sheetFixture({ flat: true, onlyGroups: ['Numbers'], retainedGroups: ['Numbers'] });
  const parts = await regenerateSheet(fixture.source, { model, edit: fixture.edit });
  assert.deepEqual(parts.map(part => part.group), ['', 'Numbers']);
  assert.deepEqual((await readRaster(parts[0].image)).data, (await readRaster(fixture.background)).data);
  const raster = await readRaster(fixture.source);
  const file = await buildSheetPsd({ raster, parts, objects: parts, review: initialReview(parts) });
  assert.deepEqual(Buffer.from(readPsd(file, { useImageData: true }).imageData.data), raster.data);
  const review = moveLayerRows(initialReview(parts), { id: parts[1].id, x: 60, y: 0 }, []);
  const shifted = await buildSheetPsd({ raster, parts, objects: parts, review });
  const { data } = readPsd(shifted, { useImageData: true }).imageData;
  const pixel = x => Array.from(data.slice((95 * raster.width + x) * 4, (95 * raster.width + x) * 4 + 4));
  assert.deepEqual(pixel(53), [16, 32, 83, 255]);
  assert.deepEqual(pixel(113), [255, 255, 255, 255]);
});

test('a marked graphic on a patterned base remains retryable when there are no editable objects', async () => {
  const fixture = await sheetFixture({ onlyGroups: ['Graphics'], retainedGroups: ['Graphics'] });
  await assert.rejects(regenerateSheet(fixture.source, { model, edit: fixture.edit }), /kept all detected objects/);
});

test('one direct VELA image edit preserves source lettering, positions, alpha and editable PSD layers', async () => {
  const fixture = await sheetFixture(), { source, width, height } = fixture;
  const requests = [];
  const parts = await regenerateSheet(source, { model, apiKey:'fixture', edit: args => requestVelaImage({...args,
    fetchImpl:async (url, init) => {
      requests.push(url);
      assert.equal(init.body.get('n'),'1');
      assert.equal(init.body.get('size'),'2048x2048');
      assert.equal(init.body.getAll('image[]').length,2);
      const {buffer} = await fixture.edit(args);
      return Response.json({data:[{b64_json:buffer.toString('base64')}]});
    }}) });
  assert.deepEqual(requests,['https://api.openai.com/v1/images/edits']);
  assert.deepEqual(parts.map(p=>p.group),['',BACKGROUND_DESIGN,'Graphics','Team names','Numbers','Logos','Text']);
  const jersey = parts.find(p=>p.group === 'Numbers');
  const number = await readRaster(jersey.image);
  const pixel = (data, w, x, y) => [...data.slice((y*w+x)*4,(y*w+x)*4+4)];
  assert.deepEqual(pixel(number.data,number.width,3,20),[255,255,255,255]);
  assert.equal(pixel(number.data,number.width,29,11)[3],0);
  const bg = await readRaster(parts[0].image), originalBg = await readRaster(fixture.background);
  assert.deepEqual(pixel(bg.data,width,53,95),pixel(originalBg.data,width,53,95));
  assert.deepEqual(pixel(bg.data,width,0,0),pixel(originalBg.data,width,0,0));
  const db = openJobStore(':memory:');
  try {
    const expiry = Date.now()+60000;
    const old = db.prepare('fixture','Generated',source,width,height,expiry);
    const sheet = db.prepare('fixture','Generated',source,width,height,expiry,model);
    assert.notEqual(sheet.id,old.id); assert.equal(db.prepare('fixture','Generated',source,width,height,expiry,model).id,sheet.id);
    const token=db.claim('fixture',sheet.id); assert.equal(db.claim('fixture',sheet.id),null);
    db.finishSheet('fixture',sheet.id,'stale',parts); assert.equal(db.get('fixture',sheet.id).state,'running');
    db.finishSheet('fixture',sheet.id,token,parts);
    const ready=db.assets('fixture',sheet.id); assert.equal(ready.job.engine,'vela');
    assert.deepEqual(Buffer.from(db.layerImage('fixture', sheet.id, jersey.id)), jersey.image);
    assert.throws(() => db.layerImage('other-project', sheet.id, jersey.id), { status: 404 });
    assert.deepEqual(Buffer.from(db.layerImage('fixture', sheet.id, jersey.id, true)), jersey.image);
    const preview=await sheetPreview(source,ready.parts,width,height); assert.equal(preview.parts.length,7);
    const originalPsd = readPsd(await buildSheetPsd({raster:await readRaster(source),parts:ready.parts,objects:ready.job.objects,review:ready.job.review}),{useImageData:true});
    assert.deepEqual(Buffer.from(originalPsd.imageData.data),(await readRaster(source)).data);
    const rows=ready.job.review.map(row=>row.name==='Jersey number'?{...row,x:20}:row);
    const saved=db.save('fixture',sheet.id,1,rows);
    const file=await buildSheetPsd({raster:await readRaster(source),parts:ready.parts,objects:ready.job.objects,review:saved.review});
    const psd=readPsd(file,{useImageData:true});
    assert.equal(psd.children[0].hidden,true);
    const n=psd.children.find(l=>l.name==='Numbers').children[0];
    assert.deepEqual([n.name,n.left,n.top],['Jersey number',70,75]);
    assert.deepEqual(pixel(psd.imageData.data,width,53,95),pixel(originalBg.data,width,53,95));
    assert.deepEqual(pixel(psd.imageData.data,width,73,95),[255,255,255,255]);
    const output = db.assets('fixture', sheet.id, true);
    assert.equal(sheetOutputScale(output.job), 2);
    const larger = await buildUpscaledSheetPsd(output, 2);
    const largerPsd = readPsd(larger, { useImageData: true });
    const largerNumber = largerPsd.children.find(layer => layer.name === 'Numbers').children[0];
    assert.deepEqual([largerPsd.width, largerPsd.height], [width * 2, height * 2]);
    assert.deepEqual([largerNumber.left, largerNumber.top], [140, 150]);
    const rgba = (x,y) => pixel(largerNumber.imageData.data, largerNumber.imageData.width, x, y);
    assert.deepEqual(rgba(6,40), [255,255,255,255]);
    assert.equal(rgba(58,22)[3], 0);
    db.cacheExport('fixture', sheet.id, saved.revision, larger, 2);
    assert.deepEqual(db.cachedExport('fixture', sheet.id, saved.revision, 2), larger);
    assert.equal(db.cachedExport('fixture', sheet.id, saved.revision), null);
  } finally {db.close();}
});

test('sheet output keeps larger artwork and legacy jobs at their original size', () => {
  const sheet = { engine: 'vela', width: 768, height: 1376, objects: [] };
  assert.equal(sheetOutputScale(sheet), 2);
  assert.equal(sheetOutputScale({ ...sheet, width: 4096 }), 1);
  assert.equal(sheetOutputScale({ ...sheet, engine: 'semantic' }), 1);
  const largeLayers = Array.from({ length: 9 }, (_, id) => ({ id, width: 2000, height: 2000 }));
  assert.equal(sheetOutputScale({ ...sheet, width: 2048, height: 2048, objects: largeLayers }), 1);
});

test('upgrading a saved artwork preserves its edits and rebuilds old cached Photoshop folders', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'syncraft-vela-upgrade-'));
  const filename = path.join(folder, 'jobs.sqlite');
  let store = openJobStore(filename);
  try {
    const source = Buffer.from('saved version'), expires = Date.now() + 60_000;
    const old = store.prepare('project', 'Artwork', source, 1, 1, expires, model);
    const base = { id: 0, name: 'Edited blue', group: 'Background design', left: 0, top: 0, width: 1, height: 1, image: source };
    store.finishSheet('project', old.id, store.claim('project', old.id), [base]);
    const saved = store.save('project', old.id, 1, [{ ...initialReview([base])[0], x: 15 }]);
    store.close();
    store = null;
    const legacy = new DatabaseSync(filename);
    try {
      const fingerprint = createHash('sha256').update(['vela-design-v2', 'vela', model].join(':')).update(source).digest('hex');
      legacy.prepare('UPDATE jobs SET design_version=2, fingerprint=?, psd=? WHERE id=?').run(fingerprint, Buffer.from('old PSD'), old.id);
      legacy.exec('ALTER TABLE jobs DROP COLUMN psd_version');
    } finally { legacy.close(); }
    store = openJobStore(filename);
    assert.equal(store.cachedExport('project', old.id, saved.revision), null);
    const upgraded = store.prepare('project', old.label, store.source('project', old.id), 1, 1, expires, model);
    assert.notEqual(upgraded.id, old.id);
    assert.equal(upgraded.state, 'prepared');
    assert.deepEqual(store.get('project', old.id).review, saved.review);
    store.cacheExport('project', old.id, saved.revision, Buffer.from('repacked PSD'));
    assert.deepEqual(store.cachedExport('project', old.id, saved.revision), Buffer.from('repacked PSD'));
  } finally {
    store?.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test('a direct background-only sheet preserves all original pixels', async () => {
  const f = await sheetFixture({ backgroundOnly: true, flat: true });
  let edits = 0;
  const parts = await regenerateSheet(f.source, {model, edit: args => { edits++; return f.edit(args); }});
  assert.equal(edits, 1);
  assert.equal(parts.length, 1); assert.deepEqual(parts[0].image, f.source);
});

test('malformed sheets and VELA errors fail without an automatic fallback or retry', async () => {
  const f = await sheetFixture();
  await assert.rejects(regenerateSheet(f.source,{model,edit:async()=>({buffer:f.source})}),/sheet size/);
  await assert.rejects(regenerateSheet(f.source,{model,edit:async({inputs})=>({buffer:inputs[1].image})}),/layer map|background|remove/);
  let edits = 0;
  await assert.rejects(regenerateSheet(f.source,{model,edit:async()=>{edits++;throw Error('VELA unavailable');}}),/VELA unavailable/);
  assert.equal(edits,1);
});

test('transparent edges of white ink retain white RGB instead of a colored fringe', () => {
  const w=20,h=12,data=Buffer.alloc(w*h*4);
  for (let y=0;y<h;y++) for(let x=0;x<w;x++){
    const green=x<5?0:x===5?128:255;
    data.set([255,green,255,255],(y*w+x)*4);
  }
  removeSheetMatte(data,w,[255,0,255]);
  assert.equal(data[3],0);
  assert.deepEqual([...data.subarray(20,24)],[255,255,255,128]);
  assert.deepEqual([...data.subarray(48,52)],[255,255,255,255]);
});

test('a saved 402 from the retired planner can retry directly and a stale attempt cannot replace its result', async () => {
  const f=await sheetFixture(), db=openJobStore(':memory:');
  try {
    const job=db.prepare('p','Saved artwork',f.source,f.width,f.height,Date.now()+60000,model);
    const first=db.claim('p',job.id);
    db.fail('p',job.id,first,'Gemini foreground analysis was unavailable (HTTP 402). VELA image generation has not started.');
    assert.equal(db.get('p',job.id).message,'Retry generation for this artwork.');
    const second=db.claim('p',job.id);
    assert.ok(second); assert.equal(db.claim('p',job.id),null);
    const parts=await regenerateSheet(f.source,{model,edit:f.edit});
    db.finishSheet('p',job.id,first,parts); assert.equal(db.get('p',job.id).state,'running');
    db.finishSheet('p',job.id,second,parts);
    assert.equal(db.get('p',job.id).state,'ready'); assert.equal(db.get('p',job.id).objects.length,7);
  } finally { db.close(); }
});
