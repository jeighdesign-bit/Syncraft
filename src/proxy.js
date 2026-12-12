import { NextResponse } from 'next/server';
import { SITE_URL } from '@/lib/site';
import { enforceRateLimit, getClientIp } from '@/lib/rateLimit';
import { ipPolicy } from '@/lib/ratePolicies.mjs';
import { updateSession } from '@/utils/supabase/proxy';

// The owner finance tracker contains private business records and must never be
// reachable from a deployed hostname, even if its source exists in a checkout.
const LOCAL_ONLY_PREFIXES = ['/admin/finance', '/api/admin/finance-snapshot'];

function isLocalHostname(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
}

export async function proxy(request) {
  const url = request.nextUrl;
  const host = request.headers.get('host')?.split(':')[0]?.toLowerCase();

  // Domain redirect
  // Redirect only Syncraft's legacy Vercel hostname. DesaynClaw is a separate
  // product and must remain independent from Syncraft.
  if (host === 'syncraft.vercel.app') {
    return NextResponse.redirect(`${SITE_URL}${url.pathname}${url.search}`, 301);
  }

  const { pathname } = url;

  if (LOCAL_ONLY_PREFIXES.some((prefix) => pathname.startsWith(prefix)) && !isLocalHostname(host)) {
    return new NextResponse('Not Found', { status: 404 });
  }

  const rule = ipPolicy(pathname, request.method, url.searchParams?.get('action'));
  if (!rule) return updateSession(request);

  const result = await enforceRateLimit({
    namespace: 'ip:' + rule.name, identifier: getClientIp(request), ip: true,
    max: rule.max, seconds: rule.seconds, previous: rule.previous, proposed: true,
    recover: ['trace-upscale', 'trace', 'trace-step3', 'proxy', 'save-asset', 'refund'].includes(rule.name),
  });
  if (!result.success) return result.response;
  const response = NextResponse.next();
  for (const [name, value] of Object.entries(result.headers)) response.headers.set(name, value);
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
