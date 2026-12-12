// All windows are seconds. A proposal can run alongside the existing limits
// without consuming their counters. Local development defaults to enforcement.
export const monitoring = () => process.env.NODE_ENV === 'production'
  ? process.env.RATE_LIMIT_MODE !== 'enforce' : process.env.RATE_LIMIT_MODE === 'monitor';
export const accountPolicy = { starts: 10, concurrent: 2, seconds: 60 };
export const operations = {
  trace: { max: 6, previous: 6 },
  vector: { max: 5, previous: 3 },
  upscale: { max: 5, previous: 3 },
  background: { max: 10 },
  extend: { max: 3, previous: 3 },
  recovery: { max: 6, previous: 3 },
  edit: { max: 6, lease: 1200 },
  logo: { max: 6, concurrent: 1, lease: 1200 },
  separate: { max: 5, seconds: 300, concurrent: 1, lease: 1200 },
  layer: { max: 20, seconds: 300 },
  b2b: { max: 10 },
  psd: { max: 5, seconds: 300, previous: 3, concurrent: 1, export: true },
  zip: { max: 6, previous: 6, concurrent: 1, export: true },
};
export const accountLimits = {
  upload: 20, 'upload-url': 20, 'upload-direct': 20,
  'payment-status': 30, 'company-payment-status': 30,
};
// Separate request limits for polling and creation on routes that do both.
export const ipLimits = {
  'trace-upscale': [180, 180], 'trace-step3': [20, 6], trace: [30, 10],
  'prepare-zip': [30, 10], 'prepare-psd': [30], 'prepare-object-psd': [30],
  'save-asset': [30, 30], upscale: [25, 6], 'remove-bg': [40, 10],
  'recovery/analyze': [10, 10], 'recovery/generate': [30, 3],
  'extend-design': [30], upload: [80, 20], crop: [30, 30], refund: [5, 5],
  proxy: [120, 120], 'v1/generate': [50], 'logo-studio/enhance': [40],
  'logo-studio': [30], 'artwork-edit': [30], 'object-layers': [20, null, 300],
  'payments/paymongo/status': [120], 'b2b/payments/paymongo/status': [120],
};

export function ipPolicy(path, method, action) {
  let name = path.replace(/^\/api\//, '').replace(/\/$/, '');
  if (!path.startsWith('/api/')) return;
  if (['upload-url','upload-direct','upload-mobile'].includes(name)) name = 'upload';
  if (['logo-studio','artwork-edit'].includes(name) && method !== 'POST') return;
  if (name === 'object-layers' && (method !== 'POST' || action !== 'separate')) return;
  if (!Object.hasOwn(ipLimits, name)) return;
  const [max, previous, seconds = 60] = ipLimits[name];
  return { name, max, previous, seconds };
}

// A single compare-and-set per account prevents competing requests from
// acquiring the last slot or consuming two counters for one rejected request.
export function admit(current, { feature, work, token, now, monitor }) {
  const policy = operations[feature];
  const window = (policy.seconds || 60) * 1000;
  const active = (current.active || []).filter(job => job.until > now);
  const starts = (current.starts || []).filter(job => job.at > now - (operations[job.feature].seconds || 60) * 1000);
  const paid = active.filter(job => !operations[job.feature].export);
  const recent = starts.filter(job => !operations[job.feature].export && job.at > now - accountPolicy.seconds * 1000);
  const same = active.filter(job => job.feature === feature);
  const history = starts.filter(job => job.feature === feature && job.at > now - window);
  const duplicate = same.some(job => job.work === work);
  const full = same.length >= (policy.concurrent ?? Infinity) || (!policy.export && paid.length >= accountPolicy.concurrent);
  const exhausted = history.length >= policy.max;
  const accountFull = !policy.export && recent.length >= accountPolicy.starts;
  const reason = duplicate ? 'ALREADY_RUNNING' : full ? 'SLOTS_FULL' :
    exhausted || accountFull ? 'RATE_LIMITED' : null;
  const wait = duplicate || full ? 5 : Math.max(1,
    exhausted ? Math.ceil((history[history.length - policy.max].at + window - now) / 1000) : 0,
    accountFull ? Math.ceil((recent[recent.length - accountPolicy.starts].at + accountPolicy.seconds * 1000 - now) / 1000) : 0);
  if (reason && !monitor) return { reason, wait };
  active.push({ feature, work, token, until: now + (policy.lease || 360) * 1000 });
  starts.push({ feature, at: now });
  return { reason, wait, state: { version: token, active, starts } };
}
