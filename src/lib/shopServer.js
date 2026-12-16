import { adminSupabase } from '@/lib/supabase';
import { slots } from './shopSpotlight.mjs';

export const table = 'shop_applications';
export const displayFields = 'id,business_name,description,location,website,asset_id,ends_at';
export const fields = displayFields + ',revision,status,contact_email,review_note,starts_at,updated_at';
export const bucket = () => adminSupabase.storage.from('shop-spotlight');
export const paths = id => slots.map(slot => id + '/' + slot + '.webp');
export const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
export const conflict = () => json({ error: 'This application has changed. Refresh before continuing.' }, 409);
export const unavailable = () => json({ error: 'Shop applications are unavailable. Please try again shortly.' }, 503);

export async function withImages(rows) {
  if (!rows.length) return [];
  const { data, error } = await bucket().createSignedUrls(rows.flatMap(row => paths(row.asset_id)), 1800);
  if (error) throw error;
  const urls = new Map(data.map(file => [file.path, file.signedUrl]));
  return rows.map(({ asset_id, ...row }) => ({
    ...row, images: Object.fromEntries(slots.map((slot, i) => [slot, urls.get(paths(asset_id)[i])]))
  }));
}
