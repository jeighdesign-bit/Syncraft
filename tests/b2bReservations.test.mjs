import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// Run with PGLITE_MODULE pointing at an isolated PGlite installation.
// Never connect to an external database, even if credentials exist.
test('B2B reservations serialize concurrent debits, replay and refund once', {skip: !process.env.PGLITE_MODULE}, async t => {
  const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE));
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('create role anon; create role authenticated; create role service_role; create schema auth; create table auth.users(id uuid primary key);');
  for (const file of ['b2b_schema','setup_b2b_generation_reservations','setup_b2b_generation_reservations']) {
    await db.exec(await readFile(new URL('../database/' + file + '.sql', import.meta.url),'utf8'));
  }
  const company = crypto.randomUUID(), key = crypto.randomUUID();
  await db.query("insert into b2b_companies(id,name,contact_email) values($1,'test','test@example.invalid')",[company]);
  await db.query("insert into b2b_api_keys(id,company_id,api_key) values($1,$2,'test')",[key,company]);
  await db.query("insert into b2b_wallets(company_id,balance_credits) values($1,40)",[company]);
  const reserve = async (op,hash='a') => (await db.query("select reserve_b2b_generation($1,$2,$3,$4,'generate',40) as result",[company,key,op,hash])).rows[0].result;
  const settle = async (id,url) => (await db.query("select settle_b2b_generation($1,$2,0.1) as result",[id,url])).rows[0].result;
  const balance = async () => (await db.query("select balance_credits from b2b_wallets")).rows[0].balance_credits;
  const [first, second] = await Promise.all([reserve('1'),reserve('2')]);
  assert.equal(first.status,'reserved');
  assert.equal(second.status,'insufficient');
  assert.equal((await reserve('1')).status,'pending');
  assert.equal((await reserve('1','b')).status,'conflict');
  assert.equal(await balance(),0);
  await Promise.all([settle(first.id,null),settle(first.id,null)]);
  assert.equal(await balance(),40);
  const next = await reserve('3');
  assert.equal(await settle(next.id,'url'),'success');
  assert.equal(await settle(next.id,null),'success');
  assert.equal((await reserve('3')).url,'url');
  assert.equal(await balance(),0);
  await db.query("update b2b_wallets set balance_credits=40");
  await reserve('4');
  const cleanup = async () => (await db.query('select release_stale_b2b_generations() as released')).rows[0].released;
  assert.equal(await cleanup(),0);
  await db.query("update b2b_usage_logs set created_at=now()-interval '20 minutes'");
  assert.equal(await cleanup(),1);
  assert.equal(await cleanup(),0);
  assert.equal(await balance(),40);
  await db.exec('set role anon');
  await assert.rejects(reserve('4'),/permission denied/);
});