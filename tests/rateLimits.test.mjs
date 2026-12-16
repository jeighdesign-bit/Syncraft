import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import * as rules from '../src/lib/ratePolicies.mjs';

const source = (await readFile(new URL('../src/lib/rateLimit.js', import.meta.url),'utf8'))
  .replace(/^import .*;\r?\n/gm,'').replace(/export /g,'');
function limiter({monitor = false, db} = {}) {
  const env = db ? { UPSTASH_REDIS_REST_URL: 'mock', UPSTASH_REDIS_REST_TOKEN: 'mock' } : {};
  return vm.runInNewContext(source + '\n({enforceRateLimit,rateSummary,finishSavedOperation})', {
    ...rules, crypto, TextEncoder, Response, console, process: { env }, monitoring: () => monitor,
    Redis: class { constructor() { return db; } }
  });
}
const req = (feature,work,identifier='acct') => ({feature,work,identifier});

test('simultaneous starts across tools and projects admit two, with independent accounts and exports', async () => {
  const {enforceRateLimit: check, rateSummary} = limiter();
  const results = await Promise.all(['trace','edit','upscale','vector','background'].map((f,i) => check(req(f,'p'+i))));
  assert.equal(results.filter(r=>r.success).length,2);
  const busy = results.find(r=>!r.success);
  assert.equal(busy.response.status,429);
  assert.equal((await busy.response.json()).code,'SLOTS_FULL');
  assert.equal((await rateSummary(1)).active,2);
  assert.ok((await check(req('trace','p1','another'))).success);
  assert.ok((await check(req('zip','p1'))).success);
  assert.equal((await check(req('zip','p2'))).response.status,429);
  await Promise.all(results.map(r => r.finish?.()));
  assert.ok((await check(req('background','p3'))).success);
});

test('same project, saved jobs, late cleanup and billing replay identity',async()=>{
  const {enforceRateLimit: check,finishSavedOperation: done} = limiter();
  const op = {...req('trace','p1'),requestId:'unique-request-1'};
  const first = await check(op);
  assert.equal((await (await check(op)).response.json()).code,'ALREADY_RUNNING');
  await first.finish();
  const next = await check(op);
  assert.ok(first.billingKey && first.billingKey===next.billingKey);
  await first.finish();
  assert.equal((await check(op)).success,false);
  const batch = await check(req('logo','batch1'));
  assert.ok(batch.success);
  assert.equal((await check(req('logo','batch2'))).success,false);
  await done('acct','logo','batch1');
  assert.ok((await check(req('logo','batch2'))).success);
});

test('all-account minute cap, retry header and export exemption',async()=>{
  const {enforceRateLimit: check} = limiter();
  for (let i=0;i<10;i++) {
    const job=await check(req(i%2?'trace':'background','p'+i));
    assert.ok(job.success);
    await job.finish();
  }
  const blocked=await check(req('upscale','p'));
  assert.equal(blocked.response.status,429);
  assert.ok(+blocked.response.headers.get('Retry-After')>0);
  assert.ok((await check(req('psd','p'))).success);
});

test('five-minute windows, lease expiry and exact time boundaries',()=>{
  let state={};
  for(let i=0;i<5;i++) {
    const value=rules.admit(state,{feature:'separate',work:String(i),token:String(i),now:i*1000});
    state={...value.state,active:[]};
  }
  const base={feature:'separate',work:'p',token:'token'};
  assert.equal(rules.admit(state,{...base,now:60000}).wait,240);
  const fresh=rules.admit(state,{...base,now:300000});
  assert.ok(fresh.state);
  assert.equal(rules.admit(fresh.state,{...base,now:301000}).reason,'ALREADY_RUNNING');
  assert.ok(rules.admit(fresh.state,{...base,now:1500000}).state);
});

test('monitoring reports proposed denials while retaining the previous enforced limit',async()=>{
  const {enforceRateLimit: check,rateSummary} = limiter({monitor:true});
  for(let i=0;i<3;i++)assert.ok((await check(req('upscale','p'+i))).success);
  assert.equal((await check(req('upscale','p4'))).success,false);
  const stats=await rateSummary(24);
  assert.equal(stats.blocked,1);
  assert.equal(stats.observed,1);
  assert.equal(stats.affected,1);
  assert.ok(!JSON.stringify(stats).includes('acct'));
});

test('independent application instances retry a conflicting distributed update',async()=>{
  let current, collisions=0;
  const db = {
    async get() { const saved=current; await new Promise(r=>setImmediate(r)); return saved; },
    async eval(script,keys,[version,raw]) {
      assert.match(script,/cjson.decode/);
      if((current?.version || '') !== version){ collisions++; return 0; }
      current=JSON.parse(raw); return 1;
    }
  };
  const a=limiter({db}), b=limiter({db});
  const starts=await Promise.all([a.enforceRateLimit(req('trace','a')),b.enforceRateLimit(req('edit','b'))]);
  assert.ok(starts.every(r=>r.success));
  assert.equal(current.active.length,2);
  assert.ok(collisions>0);
  await Promise.all(starts.map(r=>r.finish()));
  assert.equal(current.active.length,0);
});

test('payment status requires identity, limits checks, and scopes lookup to the owner',async()=>{
  const route = (await readFile(new URL('../src/app/api/payments/paymongo/status/route.js',import.meta.url),'utf8'))
    .replace(/^import .*;\r?\n/gm,'').replace(/export /g,'');
  const filters=[], query={select(){return this},eq(k,v){filters.push([k,v]);return this},single(){return {data:null}}};
  const GET=vm.runInNewContext(route+'\nGET',{URL,NextResponse:Response,console,...limiter(),
    adminSupabase:{auth:{getUser:async()=>({data:{user:{id:'owner'}}})},from:()=>query}});
  const url='https://example.invalid/api/payments/paymongo/status?localPaymentId=one';
  assert.equal((await GET(new Request(url))).status,401);
  const call=()=>GET(new Request(url,{headers:{authorization:'Bearer session'}}));
  for(let i=0;i<30;i++)assert.equal((await call()).status,404);
  assert.deepEqual(filters.slice(0,2),[['id','one'],['user_id','owner']]);
  assert.equal((await call()).status,429);
  assert.equal(filters.length,60);
});

test('admin metrics require admin authorization and accept only supported ranges',async()=>{
  const code = (await readFile(new URL('../src/app/api/admin/rate-limits/route.js',import.meta.url),'utf8'))
    .replace(/^import .*;\r?\n/gm,'').replace(/export /g,'');
  let authorized=false, reads=0;
  const GET=vm.runInNewContext(code+'\nGET',{URL,Response,
    authenticateAdminRequest:async()=>authorized?{user:{id:'admin'}}:{status:403,error:'Access denied'},
    rateSummary:async hours=>{reads++;return {hours}}});
  const request=hours=>GET(new Request('https://example.invalid/api/admin/rate-limits?hours='+hours));
  assert.equal((await request(24)).status,403);
  authorized=true;
  assert.equal((await request(25)).status,400);
  assert.equal(reads,0);
  for(const hours of [1,24,168]){
    const r=await request(hours);
    assert.equal(r.headers.get('cache-control'),'private, no-store');
    assert.equal((await r.json()).hours,hours);
  }
});

test('a blocked generation exits before billing or calling the provider',async()=>{
  const code = (await readFile(new URL('../src/app/api/remove-bg/route.js',import.meta.url),'utf8'))
    .replace(/^import .*;\r?\n/gm,'').replace(/export /g,'');
  let charges=0, submissions=0;
  const limits=limiter();
  await limits.enforceRateLimit(req('trace','one'));
  await limits.enforceRateLimit(req('upscale','two'));
  const post=vm.runInNewContext(code+'\nPOST',{...limits,NextResponse:Response,console,
    authenticateRequest:async()=>({user:{id:'acct'}}),PROJECT_ACCESS:{EDIT:'edit'},
    getProjectAccess:async()=>({project:{id:'three',user_id:'acct',trace_type:'bg_remover',original_image_url:'https://storage.invalid/input'}}),
    universalUnavailableResponse:()=>null,isOwnedStorageUrl:()=>true,validateUrlForSSRF:async()=>true,getAllowedStorageHosts:()=>[],
    scopedProjectOperation:()=>null,CREDIT_COST:{removeBg:2},chargeCreditsVerified:async()=>{charges++},
    fal:{subscribe:async()=>{submissions++}}});
  const response=await post(new Request('https://example.invalid/api/remove-bg',{method:'POST',body:JSON.stringify({projectId:'three'})}));
  assert.equal(response.status,429);
  assert.equal((await response.json()).code,'SLOTS_FULL');
  assert.equal(charges,0);
  assert.equal(submissions,0);
});

test('countdown disables only the affected action and ends on the server deadline',async()=>{
  const code=(await readFile(new URL('../src/lib/useRateCooldown.js',import.meta.url),'utf8'))
    .replace(/^import .*;\r?\n/gm,'').replace(/export /g,'');
  let now=0, timer, value, cleanup;
  const { reportCooldown, useRateCooldown }=vm.runInNewContext(code+'\n({reportCooldown,useRateCooldown})',{
    window:new EventTarget(),Event,Date:{now:()=>now},useEffect:work=>{cleanup=work()},
    useState:()=>[0,next=>{value=next}],setTimeout:work=>{timer=work},clearTimeout:()=>{timer=null}
  });
  useRateCooldown('trace');
  reportCooldown('logo',{status:429},{retryAfter:10});
  assert.equal(value,0);
  reportCooldown('trace',{status:429},{retryAfter:7});
  assert.equal(value,7);
  now=4500;timer();assert.equal(value,3);
  now=7000;timer();assert.equal(value,0);assert.equal(timer,null);
  cleanup();
});
