import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import * as policies from '../src/lib/ratePolicies.mjs';

const strip = async p => (await readFile(new URL('../src/' + p, import.meta.url), 'utf8'))
  .replace(/^import .*;\r?\n/gm,'').replace(/export /g,'');
const code = await strip('lib/rateLimit.js') + '\n' + await strip('proxy.js') + '\n({proxy, enforceRateLimit})';
for (const behavior of ['throw','timeout','missing']) test('protected routes return JSON 503 on Redis ' + behavior, async () => {
  const env = { NODE_ENV: 'production' };
  if (behavior !== 'missing') Object.assign(env, { UPSTASH_REDIS_REST_URL: 'https://example.invalid', UPSTASH_REDIS_REST_TOKEN: 'test' });
  const { proxy, enforceRateLimit } = vm.runInNewContext(code, {
    ...policies, monitoring: () => false, process: { env }, crypto, TextEncoder, Response,
    console: { error() {} }, NextResponse: { next: () => Response.json({}) },
    Redis: class { async get() { throw Error('offline'); } },
    Ratelimit: class {
      static slidingWindow() { return {}; }
      async limit() {
        if (behavior === 'throw') throw Error('offline');
        return { success: true, reason: 'timeout', reset: 0 };
      }
    }
  });
  const response = await proxy({ nextUrl: new URL('https://example.invalid/api/upload'), headers: new Headers() });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('Retry-After'), '30');
  assert.equal((await response.json()).code, 'RATE_LIMIT_SERVICE_UNAVAILABLE');
  const result = await enforceRateLimit({ feature: 'trace', identifier: 'owner', work: 'project' });
  assert.equal(result.response.status, 503);
  const recovery = await enforceRateLimit({ namespace: 'status', identifier: 'owner', max: 10, recover: true });
  assert.ok(recovery.success);
});
