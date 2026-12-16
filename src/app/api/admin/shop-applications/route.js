import { randomUUID } from 'node:crypto';
import { authenticateAdminRequest } from '@/lib/adminAuth';
import { adminSupabase } from '@/lib/supabase';
import { boundedCommunityRequest } from '@/lib/community.mjs';
import { shopReview } from '@/lib/shopSpotlight.mjs';
import { table, fields, json, conflict, unavailable, withImages } from '@/lib/shopServer';

export async function GET(request) {
  const auth = await authenticateAdminRequest(request);
  if (!auth.user) return json({ error: auth.error }, auth.status);
  const params = new URL(request.url).searchParams;
  const page = Number(params.get('page') || 0);
  if (!Number.isSafeInteger(page) || page < 0 || page > 100000) return json({ error: 'Invalid page.' }, 400);
  let query = adminSupabase.from(table).select(fields).neq('status', 'withdrawn');
  if (params.get('pending') === '1') query = query.eq('status', 'pending');
  const { data, error } = await query.order('updated_at', { ascending: false }).order('id').range(page * 12, page * 12 + 12);
  if (error) return unavailable();
  try { return json({ applications: await withImages(data.slice(0, 12)), more: data.length > 12 }); }
  catch { return unavailable(); }
}

export async function PATCH(request) {
  const auth = await authenticateAdminRequest(request);
  if (!auth.user) return json({ error: auth.error }, auth.status);
  const body = await boundedCommunityRequest(request, 4096).then(r => r.json()).catch(() => null);
  let review;
  try { review = shopReview(body); }
  catch (error) { return json({ error: error.message }, 400); }
  const now = new Date().toISOString();
  const { data, error } = await adminSupabase.from(table).update({ ...review, reviewed_by: auth.user.id,
    revision: randomUUID(), updated_at: now, reviewed_at: now })
    .eq('id', body.id).eq('revision', body.revision).in('status', ['pending','approved']).select('id').maybeSingle();
  if (error) return unavailable();
  return data ? json({ status: review.status }) : conflict();
}
