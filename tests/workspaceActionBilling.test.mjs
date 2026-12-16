import { projectRequestStubs } from './helpers/projectRequest.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import sharp from 'sharp';
import { artworkCutout, finalArtworkRaster } from '../src/lib/artworkExport.mjs';
import {CREDIT_COST} from '../src/lib/pricing.js';
import {ARTWORK_EDIT_COST,ARTWORK_EDIT_MODEL} from '../src/lib/artworkEditPolicy.mjs';
import * as aspect from '../src/lib/aspectRatio.js';
import {universalUnavailableResponse} from '../src/lib/universalAvailability.mjs';

async function source(route){return (await readFile(new URL(`../src/app/api/${route}/route.js`,import.meta.url),'utf8')).replace(/^import[\s\S]*?;\r?\n/gm,'').replace(/export /g,'').replace("const sharp = (await import('sharp')).default;",'');}

async function backgroundHarness(overrides = {}) {
  const project = { id: 'p', user_id: 'owner', trace_type: 'mockup', original_image_url: 'reference.jpg',
    generated_image_url: 'flat.png', upscaled_image_url: 'hd.png', svg_url: 'art.svg', zip_url: 'art.zip',
    canvas_data: { prepared_source_url: 'reference.jpg' }, ...overrides };
  const inputs = [], charges = [], refunds = [];
  const adminSupabase = {
    auth: { getUser: async () => ({data: {user: {id: 'owner'}}}) },
    from() {
      let patch;
      const filters = [];
      const save = () => {
        if (!filters.every(([key, value]) => (key === 'canvas_data' && project[key] ? JSON.stringify(project[key]) : project[key]) === value))
          return { data: null };
        Object.assign(project, patch);
        return { data: {id: project.id} };
      };
      return { update(values) { patch = values; return this; }, select() { return this; },
        eq(key, value) { filters.push([key, value]); return this; }, is(key, value) { return this.eq(key, value); },
        maybeSingle: save, then(resolve) { resolve(save()); } };
    },
  };
  const context = {
    ...projectRequestStubs(adminSupabase), adminSupabase, artworkCutout, finalArtworkRaster,
    NextResponse: Response, PROJECT_ACCESS: {EDIT:'edit'}, CREDIT_COST, universalUnavailableResponse,
    getProjectAccess: async () => ({ project: structuredClone(project) }), console: {log(){},error(){}},
    isOwnedStorageUrl: () => true, validateUrlForSSRF: async () => true, getAllowedStorageHosts: () => [],
    enforceRateLimit: async () => ({ success: true }), DEFAULT_MAX_IMAGE_BYTES: 1000,
    chargeCreditsVerified: async charge => { charges.push(charge.amount); return {transactionId:'c'}; },
    refundCreditVerified: async item => { refunds.push(item.chargeTransactionId); return {refunded:true}; },
    fal: { subscribe: async (_, { input }) => {
      inputs.push(input.image_url);
      return { data: { image: { url: 'provider.png' } } };
    } },
    recordProviderUsage() {}, getAllowedProviderHosts: () => [], markCreditTransaction() {},
    fetchWithSSRFProtection: async () => ({response:{ok:true},buffer:Buffer.from('png')}),
    uploadToR2: async () => 'transparent.png',
  };
  const post = vm.runInNewContext(await source('remove-bg')+'\nPOST',context);
  const run = (opts = {}) => post(new Request('https://app.test/api/remove-bg', {method:'POST',
    headers: {authorization:'Bearer test'}, body:JSON.stringify({projectId:'p',...opts})}));
  return {project, inputs, charges, refunds, run, context};
}

test('workspace sends Artwork Preview to the provider, preserves project files and reuses a saved PNG', async () => {
  for (const upscaled_image_url of ['hd.png', null]) {
    const h = await backgroundHarness({upscaled_image_url});
    const previous = structuredClone(h.project);
    const expectedOutput = upscaled_image_url || 'flat.png';
    assert.equal((await h.run({expectedOutput})).status, 200);
    assert.equal(artworkCutout(h.project), 'transparent.png');
    assert.equal(h.project.canvas_data.prepared_source_url, previous.original_image_url);
    assert.deepEqual({...h.project, canvas_data: previous.canvas_data}, previous);
    assert.equal((await (await h.run({expectedOutput})).json()).cached, true);
    assert.deepEqual(h.inputs, [expectedOutput]);
    assert.deepEqual(h.charges, [2]);
    h.project.upscaled_image_url = 'different.png';
    assert.equal(artworkCutout(h.project), null);
    assert.equal((await h.run({expectedOutput})).status, 409);
    assert.deepEqual(h.charges, [2]);
  }
});

test('missing or refunded workspace output cannot trigger processing of the reference', async () => {
  for (const generated_image_url of [null, 'REFUNDED']) {
    const h = await backgroundHarness({ generated_image_url, upscaled_image_url: null });
    assert.equal((await h.run({keepOriginal:true})).status, 400);
    assert.deepEqual(h.inputs, []);
    assert.deepEqual(h.charges, []);
  }
});

test('output changed while removing background leaves newer artwork intact and refunds the charge', async () => {
  const h = await backgroundHarness();
  h.context.uploadToR2 = async () => { h.project.upscaled_image_url = 'new.png'; return 'old-cutout.png'; };
  assert.equal((await h.run()).status, 500);
  assert.deepEqual(h.refunds, ['c']);
  assert.equal(h.project.upscaled_image_url, 'new.png');
  assert.equal(h.project.canvas_data.background_cutout, undefined);
  assert.equal(h.project.refunded, undefined);
});

test('standalone BG Remover still takes the upload and saves its own result once', async () => {
  const h = await backgroundHarness({trace_type:'bg_remover', generated_image_url:null, upscaled_image_url:null});
  assert.equal((await h.run({keepOriginal:true})).status, 200);
  assert.equal(h.project.generated_image_url, 'transparent.png');
  assert.equal(h.project.original_image_url, 'reference.jpg');
  assert.equal((await h.run({keepOriginal:true})).status, 409);
  assert.deepEqual(h.inputs, ['reference.jpg']);
  assert.deepEqual(h.charges, [2]);
});

test('AI Edit invokes verified billing with exactly four credits',async()=>{
  const charges=[];
  const context={process:{env:{SUPABASE_SERVICE_ROLE_KEY:'isolated-test'}},createArtworkEditService:deps=>deps,ARTWORK_EDIT_COST,ARTWORK_EDIT_MODEL,
    chargeCreditsVerified:async input=>{charges.push(input);return {transactionId:'test-charge'};}};
  const service=vm.runInNewContext(await source('artwork-edit')+'\nserviceFor("owner")',context);
  await service.charge({actorId:'owner',projectId:'test-project',requestId:'test-request'});
  assert.equal(charges.length,1);assert.equal(charges[0].amount,4);assert.equal(charges[0].feature,'artwork_edit');
  assert.equal(charges[0].idempotencyKey,'artwork-edit:test-project:test-request');
});

for(const [route,amount,feature] of [['remove-bg',2,'background_removal'],['extend-design',6,'extend_design']]){
  test(`${route} invokes verified billing with exactly ${amount} credits after validation`,async()=>{
    const charges=[];let providers=0;
    const project={id:'test-project',user_id:'owner',trace_type:'mockup',original_image_url:'https://storage.test/source.png',generated_image_url:'https://storage.test/flat.png'};
    const raster=await sharp({create:{width:256,height:256,channels:3,background:'#7724ab'}}).png().toBuffer();
    const context={artworkCutout,finalArtworkRaster,...aspect,sharp,Buffer,Response,Request,AbortSignal,URL,CREDIT_COST,universalUnavailableResponse,NextResponse:Response,
      console:{log(){},error(){},warn(){}},PROJECT_ACCESS:{EDIT:'edit'},
      adminSupabase:{auth:{getUser:async()=>({data:{user:{id:'owner'}}})}},
      getProjectAccess:async()=>({project}),enforceRateLimit:async()=>({success:true}),isOwnedStorageUrl:()=>true,
      validateUrlForSSRF:async()=>true,getAllowedStorageHosts:()=>['storage.test'],DEFAULT_MAX_IMAGE_BYTES:10e6,
      fetchWithSSRFProtection:async()=>({response:{ok:true},buffer:raster}),
      chargeCreditsVerified:async input=>{charges.push(input);throw Object.assign(new Error('Isolated billing boundary'),{code:'INSUFFICIENT_CREDITS'});},
      fal:{subscribe:async()=>{providers++;throw new Error('No provider calls permitted');}},
    };
    Object.assign(context, projectRequestStubs(context.adminSupabase));
    const post=vm.runInNewContext(await source(route)+'\nPOST',context);
    const response=await post(new Request(`https://app.test/api/${route}`,{method:'POST',headers:{authorization:'Bearer isolated-test','content-type':'application/json'},body:JSON.stringify({projectId:project.id,pads:{left:0,right:32,top:0,bottom:0}})}));
    assert.equal(response.status,403);assert.equal(charges.length,1);assert.equal(charges[0].amount,amount);assert.equal(charges[0].feature,feature);assert.equal(providers,0);
  });
}
