import { createClient } from '@/utils/supabase/server';
import { adminSupabase } from '@/lib/supabase';
import { adobePluginsEnabled } from '@/lib/adobe/config.mjs';
import { approvePairing, claimPairing, desktopToken, failure, revokePairing, startPairing } from '@/lib/adobe/session';

export const runtime = 'nodejs';

export async function POST(request) {
  if (!adobePluginsEnabled() || !adminSupabase) return failure(503, 'Syncraft for Adobe is unavailable.');
  const body = await request.json().catch(() => null);
  if (body?.action === 'start') return startPairing(request);
  if (body?.action === 'approve') {
    if (request.headers.get('origin') !== new URL(request.url).origin) return failure(403, 'Open the connection page on Syncraft.');
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return failure(401, 'Sign in to Syncraft to connect Photoshop.');
    return approvePairing(request, user, body.id, body.code);
  }
  const token = desktopToken(request);
  if (!token) return failure(401, 'Start a new connection from the Syncraft panel.');
  if (body?.action === 'claim') return claimPairing(request, token);
  if (body?.action === 'sign-out') return revokePairing(token);
  return failure(400, 'Unknown sign-in action.');
}
