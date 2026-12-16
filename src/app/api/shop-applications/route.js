import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { adminSupabase } from '@/lib/supabase';
import { authenticateRequest } from '@/lib/projectAccess';
import { enforceRateLimit } from '@/lib/rateLimit';
import { boundedCommunityRequest, isCommunityId } from '@/lib/community.mjs';
import { slots, shopDetails, shopStatus } from '@/lib/shopSpotlight.mjs';
import { table, fields, displayFields, bucket, paths, json, conflict, unavailable, withImages } from '@/lib/shopServer';

export const runtime = 'nodejs';
const unauthorized = () => json({ error: 'Sign in to continue.' }, 401);

export async function GET(request) {
  const { user } = await authenticateRequest(request);
  if (!user) return unauthorized();
  try {
    if (new URL(request.url).searchParams.has('mine')) {
      const { data, error } = await adminSupabase.from(table).select(fields).eq('user_id', user.id).maybeSingle();
      if (error) return unavailable();
      return json({ application: data ? (await withImages([data]))[0] : null });
    }
    const now = new Date().toISOString();
    const { data, error } = await adminSupabase.from(table).select(displayFields)
      .eq('status', 'approved').lte('starts_at', now).gt('ends_at', now);
    if (error) return unavailable();
    const selected = data[Math.floor(Math.random() * data.length)];
    return json({ shop: selected ? (await withImages([selected]))[0] : null });
  } catch { return unavailable(); }
}

async function normalize(file) {
  if (!file?.size || typeof file.arrayBuffer !== 'function') throw new Error();
  const image = sharp(Buffer.from(await file.arrayBuffer()), { limitInputPixels: 20_000_000 });
  const meta = await image.metadata();
  if (!['jpeg', 'webp', 'png'].includes(meta.format) || meta.pages > 1) throw new Error();
  return image.rotate().resize(1000, 1000, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 88 }).toBuffer();
}

export async function POST(request) {
  const { user } = await authenticateRequest(request);
  if (!user) return unauthorized();
  const limit = await enforceRateLimit({ namespace: 'shop-submit', identifier: user.id, max: 5, seconds: 60 });
  if (!limit.success) return limit.response;
  let form, details;
  try {
    form = await (await boundedCommunityRequest(request, 4 * 1024 * 1024)).formData();
  } catch (error) {
    return error.message === 'REQUEST_TOO_LARGE' ? json({ error: 'Use smaller images (4 MB combined after compression).' }, 413)
      : json({ error: 'Invalid upload.' }, 400);
  }
  try {
    details = shopDetails({ ...Object.fromEntries(form), consent: form.get('consent') === 'true' });
  } catch (e) { return json({ error: e.message }, 400); }
  const { data: previous, error } = await adminSupabase.from(table).select('revision,status,asset_id,ends_at')
    .eq('user_id', user.id).maybeSingle();
  if (error) return unavailable();
  if (previous && (previous.revision !== form.get('revision') ||
    !['withdrawn', 'rejected', 'expired'].includes(shopStatus(previous)))) return conflict();

  const images = [];
  try {
    for (const slot of slots) images.push(await normalize(form.get(slot)));
  } catch { return json({ error: 'Choose a logo and two still JPG, PNG or WebP images under 20 megapixels each.' }, 400); }

  const asset_id = randomUUID();
  const uploads = paths(asset_id);
  const storage = bucket();
  const cleanup = files => storage.remove(files).catch(() => {});
  try {
    for (const [i, image] of images.entries()) {
      const upload = await storage.upload(uploads[i], image, { contentType: 'image/webp' });
      if (upload.error) throw upload.error;
    }
  } catch { await cleanup(uploads); return unavailable(); }

  const now = new Date().toISOString();
  const row = { ...details, user_id: user.id, asset_id, status: 'pending', consent_at: now,
    revision: randomUUID(), updated_at: now, starts_at: null, ends_at: null, reviewed_at: null, reviewed_by: null, review_note: '' };
  const write = previous ? adminSupabase.from(table).update(row).eq('user_id', user.id).eq('revision', previous.revision)
    : adminSupabase.from(table).insert(row);
  const saved = await write.select('id').maybeSingle();
  if (saved.error || !saved.data) {
    // A transport failure can happen after commit. Only delete on a definite conflict.
    if (!saved.error || saved.error.code === '23505') { await cleanup(uploads); return conflict(); }
    return unavailable();
  }
  if (previous) await cleanup(paths(previous.asset_id));
  return json({ status: 'pending' }, 201);
}

export async function DELETE(request) {
  const { user } = await authenticateRequest(request);
  if (!user) return unauthorized();
  const body = await boundedCommunityRequest(request, 1024).then(r => r.json()).catch(() => null);
  if (!isCommunityId(body?.revision)) return json({ error: 'Invalid revision.' }, 400);
  const { data, error } = await adminSupabase.from(table).update({ status: 'withdrawn', revision: randomUUID(),
    updated_at: new Date().toISOString(), starts_at: null, ends_at: null })
    .eq('user_id', user.id).eq('revision', body.revision).select('id').maybeSingle();
  if (error) return unavailable();
  return data ? json({ status: 'withdrawn' }) : conflict();
}
