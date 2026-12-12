import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { accountLimits, operations, admit, monitoring } from "./ratePolicies.mjs";

// Next can load different copies of this module in each route bundle.
// Keep development limits and local diagnostics shared within the process.
const stateKey = Symbol.for('syncraft.rateLimit.v2');
const { local, events } = globalThis[stateKey] ??= { local: new Map(), events: [] };
const limiters = new Map();
const prefix = 'syncraft:limits:v2:' + (process.env.VERCEL_ENV || process.env.NODE_ENV || 'local');
let client;
let cleanup = 0;

function redis() {
  const url = process.env.UPSTASH_REDIS_REST_URL, token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) return client ??= new Redis({ url, token, retry: false, signal: () => AbortSignal.timeout(4000) });
  if (process.env.NODE_ENV === 'production') throw new Error('Rate limit credentials missing');
  return null;
}

function memory(key) {
  const now = Date.now();
  if (now >= cleanup) {
    for (const [k, item] of local) if (item.expires <= now) local.delete(k);
    cleanup = now + 60000;
  }
  const item = local.get(key);
  return item?.expires > now ? item.value : undefined;
}

async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes).slice(0,16), b => b.toString(16).padStart(2,'0')).join('');
}

function denied(code, seconds, max) {
  const wait = Math.max(1, Math.ceil(seconds) || 1);
  const unavailable = code === 'RATE_LIMIT_SERVICE_UNAVAILABLE';
  const error = unavailable ? 'Service temporarily unavailable. Please try again shortly.' :
    code === 'ALREADY_RUNNING' ? 'This operation is already running. Check its progress before trying again.' :
    code === 'SLOTS_FULL' ? 'Wait for an active operation to finish before starting another.' :
    `Please wait ${wait} seconds before trying again.`;
  return { success: false, response: Response.json({ code, error, retryAfter: wait }, {
    status: unavailable ? 503 : 429,
    headers: { 'Cache-Control': 'private, no-store', 'Retry-After': String(wait),
      ...(max ? { 'X-RateLimit-Limit': String(max), 'X-RateLimit-Remaining': '0' } : {}) },
  }) };
}

// Only anonymous event summaries, no IP addresses, project IDs, or prompts.
export async function recordLimitEvent(kind, feature, account) {
  const at = Date.now();
  const item = { kind, feature, account: account ? await digest(prefix + account) : null, at, id: crypto.randomUUID() };
  try {
    const db = redis();
    if (db) {
      const key = prefix + ':events';
      await db.pipeline().zadd(key, { score: at, member: JSON.stringify(item) })
        .zremrangebyscore(key, 0, at - 604800000).zremrangebyrank(key, 0, -10001).expire(key, 604800).exec();
      return;
    }
  } catch { console.warn('[Rate Limit] Metrics unavailable', kind, feature); }
  events.push(item);
  if (events.length > 10000) events.shift();
}

export async function rateSummary(hours) {
  const now = Date.now(), since = now - hours * 3600000;
  const db = redis();
  let active = 0;
  let rows = events.filter(item => item.at >= since);
  if (db) {
    active = await db.zcount(prefix + ':active', now, '+inf');
    const remote = await db.zrange(prefix + ':events', since, '+inf', { byScore: true });
    rows = [...rows, ...remote.map(value => typeof value === 'string' ? JSON.parse(value) : value)];
  } else {
    for (const { value } of local.values()) active += value.active?.filter(job => job.until > now && !operations[job.feature].export).length || 0;
  }
  const affected = new Set(), features = {};
  const counts = { blocked: 0, observed: 0, provider: 0, unavailable: 0 };
  for (const row of rows) {
    counts[row.kind]++;
    if (row.kind === 'blocked' || row.kind === 'observed') {
      if (row.account) affected.add(row.account);
      features[row.feature] = (features[row.feature] || 0) + 1;
    }
  }
  return { ...counts, active, affected: affected.size, monitor: monitoring(), local: !db,
    features: Object.entries(features).sort((a,b) => b[1]-a[1]).slice(0,5), capped: rows.length >= 10000 };
}

async function checkWindow(namespace, id, max, seconds, fallback = false) {
  const db = fallback ? null : redis();
  const key = prefix + ':' + namespace;
  if (!db) {
    const record = memory(key + ':' + id) || { count: 0, reset: Date.now() + seconds * 1000 };
    const success = record.count < max;
    if (success) record.count++;
    local.set(key + ':' + id, { expires: record.reset, value: record });
    return { success, remaining: Math.max(0, max - record.count), reset: record.reset };
  }
  const cacheKey = key + ':' + max + ':' + seconds;
  if (!limiters.has(cacheKey)) limiters.set(cacheKey, new Ratelimit({
    redis: db, limiter: Ratelimit.slidingWindow(max, seconds + ' s'), prefix: key, timeout: 4500,
  }));
  const result = await limiters.get(cacheKey).limit(id);
  if (result.reason === 'timeout') throw new Error('Rate limit timeout');
  return result;
}

// Redis serializes this compare-and-set. Only the winning version can write
// the account state and its active-job index. Expired owners cannot undo a replacement.
const commit = `
local old = redis.call('get',KEYS[1])
if (old and cjson.decode(old).version or '') ~= ARGV[1] then return 0 end
redis.call('set',KEYS[1],ARGV[2],'EX',1800)
redis.call('zremrangebyscore',KEYS[2],'-inf',ARGV[3])
if ARGV[4] ~= '' then redis.call('zrem',KEYS[2],ARGV[4]) end
if ARGV[5] ~= '' then redis.call('zadd',KEYS[2],ARGV[6],ARGV[5]) end
redis.call('expire',KEYS[2],1800)
return 1`;

async function mutateAccount(id, transform) {
  const key = prefix + ':jobs:' + id;
  const db = redis();
  for (let n = 0; n < 8; n++) {
    const previous = (db ? await db.get(key) : memory(key)) || {};
    const next = transform(previous);
    if (!next.state) return next;
    if (!db) {
      local.set(key, { value: next.state, expires: Date.now() + 1800000 });
      return next;
    }
    const added = next.add;
    if (await db.eval(commit, [key, prefix + ':active'], [
      previous.version || '', JSON.stringify(next.state), Date.now(), next.remove || '',
      added?.token || '', added?.until || 0,
    ])) return next;
  }
  throw new Error('Busy account');
}

async function finish(id, matches) {
  try {
    await mutateAccount(id, previous => {
      const job = previous.active?.find(matches);
      if (!job) return {};
      return { remove: job.token, state: { ...previous, version: crypto.randomUUID(),
        active: previous.active.filter(item => item.token !== job.token) } };
    });
  } catch { console.warn('[Rate Limit] Slot release delayed'); }
}

// Only call with a terminal job ID and actor read from the saved job.
export async function finishSavedOperation(id, feature, work) {
  const key = await digest(work);
  await finish(id, job => job.feature === feature && job.work === key);
}

export async function enforceRateLimit(options) {
  const { feature, identifier, work, ip = false, recover = false, proposed = false } = options;
  const namespace = options.namespace || feature || options.key;
  const id = String(identifier || options.key || 'anonymous');
  const monitor = monitoring();
  const policy = Object.hasOwn(operations, feature) ? operations[feature] : null;
  const seconds = options.seconds ?? (options.windowMs || 60000) / 1000;
  const max = Number(options.max ?? options.limit ?? accountLimits[namespace]);
  const account = ip || namespace?.startsWith('adobe:') ? null : id.split(':')[0];
  const check = async (scope, cap, duration, observe, fallback = false) => {
    if (!Number.isInteger(cap) || cap <= 0) throw new Error('Invalid rate limit');
    const result = await checkWindow(scope, id, cap, duration, fallback);
    if (!result.success) {
      await recordLimitEvent(observe ? 'observed' : 'blocked', namespace, account);
      if (!observe) return denied('RATE_LIMITED', (result.reset - Date.now()) / 1000, cap);
    }
    return { success: true, headers: { 'X-RateLimit-Limit': String(cap), 'X-RateLimit-Remaining': String(result.remaining) } };
  };
  try {
    if (feature && !policy) throw new Error('Unknown operation');
    if (!policy) {
      if (monitor && proposed && options.previous) {
        const baseline = await check(namespace + ':baseline', options.previous, options.previousSeconds || seconds, false);
        if (!baseline.success || options.previous === max) return baseline;
      }
      return await check(namespace, max, seconds, monitor && proposed);
    }
    if (!identifier || !work) throw new Error('Missing operation identity');
    if (monitor && policy.previous && !options.existingGuard) {
      const baseline = await check(feature + ':baseline', policy.previous, policy.seconds || 60, false);
      if (!baseline.success) return baseline;
    }
    const token = crypto.randomUUID(), key = await digest(work);
    const result = await mutateAccount(id, previous => {
      const next = admit(previous, { feature, work: key, token, monitor, now: Date.now() });
      if (next.state && !policy.export) next.add = next.state.active.at(-1);
      return next;
    });
    if (result.reason) {
      await recordLimitEvent(monitor ? 'observed' : 'blocked', feature, account);
      if (!result.state) return denied(result.reason, result.wait);
    }
    const requestId = options.requestId;
    const billingKey = typeof requestId === 'string' && /^[a-zA-Z0-9._-]{12,80}$/.test(requestId)
      ? 'request:' + feature + ':' + id + ':' + key + ':' + requestId : null;
    return { success: true, billingKey, finish: () => finish(id, job => job.token === token) };
  } catch {
    console.error('[Rate Limit] Service unavailable for', namespace);
    // Do not wait for a second Redis timeout on the error path.
    events.push({ kind: 'unavailable', feature: namespace, at: Date.now() });
    if (events.length > 10000) events.shift();
    if (recover && !policy && Number.isInteger(max) && max > 0) return check(namespace, max, seconds, false, true);
    return denied('RATE_LIMIT_SERVICE_UNAVAILABLE', 30);
  }
}

export function getClientIp(request) {
  return request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || 'unknown';
}
