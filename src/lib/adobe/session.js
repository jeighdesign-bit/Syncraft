import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { adminSupabase } from '@/lib/supabase';
import { enforceRateLimit, getClientIp } from '@/lib/rateLimit';
import { ADOBE_PAIR_MINUTES, ADOBE_SESSION_DAYS, UUID } from './config.mjs';

const sessions = () => adminSupabase.from('adobe_plugin_sessions');
const now = () => new Date().toISOString();
const digest = (value) => createHash('sha256').update(value).digest('hex');
const unavailable = () => failure(503, 'Adobe plugin sign-in is temporarily unavailable.');

export function failure(status, message) {
  return Response.json({ error: message }, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export function desktopToken(request) {
  const match = /^Bearer ([0-9a-f-]{36})\.([0-9a-f]{64})$/.exec(request.headers.get('authorization') || '');
  return match && UUID.test(match[1]) ? { id: match[1], secretHash: digest(match[2]) } : null;
}

export async function pluginLimit(request, action, max, suffix = getClientIp(request)) {
  return enforceRateLimit({ namespace: `adobe:v1:${action}`, identifier: suffix, max });
}

export async function startPairing(request) {
  const limit = await pluginLimit(request, 'pair-start', 8);
  if (!limit.success) return limit.response;
  const id = randomUUID();
  const secret = randomBytes(32).toString('hex');
  const code = randomBytes(4).toString('hex').toUpperCase();
  const expiresAt = new Date(Date.now() + ADOBE_PAIR_MINUTES * 60_000).toISOString();
  const { error } = await sessions().insert({ id, secret_hash: digest(secret), code_hash: digest(code), expires_at: expiresAt });
  if (error) return unavailable();
  return Response.json({ token: `${id}.${secret}`, code, connectPath: `/adobe-plugins/connect?pair=${id}`, expiresAt });
}

export async function approvePairing(request, user, id, code) {
  if (typeof id !== 'string' || !UUID.test(id) || typeof code !== 'string' || !/^[0-9A-F]{8}$/i.test(code.trim())) {
    return failure(400, 'Enter the eight-character code shown in the Syncraft panel.');
  }
  const [byIp, byPair] = await Promise.all([pluginLimit(request, 'pair-approve-ip', 10), pluginLimit(request, 'pair-approve', 8, id)]);
  if (!byIp.success) return byIp.response;
  if (!byPair.success) return byPair.response;
  const { data, error } = await sessions().update({ user_id: user.id })
    .eq('id', id).eq('code_hash', digest(code.trim().toUpperCase()))
    .is('user_id', null).gt('expires_at', now()).select('id').maybeSingle();
  if (error) return unavailable();
  if (!data) return failure(400, 'That code is incorrect or expired. Start again in the Syncraft panel.');
  return Response.json({ connected: true });
}

function tokenQuery(query, token) {
  return query.eq('id', token.id).eq('secret_hash', token.secretHash).gt('expires_at', now());
}

export async function claimPairing(request, token) {
  const limit = await pluginLimit(request, 'pair-claim', 30, token.id);
  if (!limit.success) return limit.response;
  const { data, error } = await tokenQuery(sessions().select('user_id,claimed_at,expires_at'), token).maybeSingle();
  if (error) return unavailable();
  if (!data) return failure(401, 'This connection expired. Start again in the Syncraft panel.');
  if (!data.user_id) return Response.json({ status: 'pending' }, { status: 202 });
  if (!data.claimed_at) {
    const expiresAt = new Date(Date.now() + ADOBE_SESSION_DAYS * 86_400_000).toISOString();
    const claimed = await tokenQuery(sessions().update({ claimed_at: now(), expires_at: expiresAt }), token)
      .is('claimed_at', null).eq('user_id', data.user_id).select('id').maybeSingle();
    if (claimed.error) return unavailable();
  }
  return Response.json({ status: 'connected' });
}

export async function revokePairing(token) {
  const { error } = await tokenQuery(sessions().delete(), token);
  return error ? unavailable() : new Response(null, { status: 204 });
}

export async function authenticateDesktop(request, action, max = 100) {
  const token = desktopToken(request);
  if (!token) return { response: failure(401, 'Connect your Syncraft account first.') };
  const limit = await pluginLimit(request, action, max, token.id);
  if (!limit.success) return { response: limit.response };
  const { data, error } = await tokenQuery(sessions().select('user_id'), token).not('claimed_at', 'is', null).maybeSingle();
  if (error) return { response: unavailable() };
  if (!data?.user_id) return { response: failure(401, 'Your session expired. Sign in to Syncraft again.') };
  const { data: account, error: accountError } = await adminSupabase.auth.admin.getUserById(data.user_id);
  const user = account?.user;
  if (accountError?.status >= 500) return { response: unavailable() };
  if (!user || (user.banned_until && Date.parse(user.banned_until) > Date.now())) {
    return { response: failure(401, 'Your Syncraft session is no longer available.') };
  }
  return { user };
}
