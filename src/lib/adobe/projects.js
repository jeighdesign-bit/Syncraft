import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { adminSupabase } from '@/lib/supabase';
import { CREDIT_COST } from '@/lib/pricing';
import { EXTRACTION_RESOLUTIONS, DEFAULT_EXTRACTION_RESOLUTION } from '@/lib/extractionResolution.mjs';
import { getProjectAccess, PROJECT_RETENTION_MS } from '@/lib/projectAccess';
import { getUploadUrl, uploadToR2 } from '@/lib/cloudflare';
import { fetchStoredAsset } from '@/lib/storageDownload';
import { DEFAULT_MAX_IMAGE_BYTES, isOwnedStorageUrl } from '@/lib/ssrf';
import { sanitizeUploadFileName } from '@/lib/uploadPolicy.mjs';
import { ADOBE_PROJECT_TYPES } from './config.mjs';
import { cropPixels, eraseMask } from './media.mjs';
import { failure } from './session';

export const stages = { source: 'original_image_url', flat: 'generated_image_url', hd: 'upscaled_image_url', vector: 'svg_url' };
const keys = Object.values(stages);

export function revision(project) {
  return createHash('sha256').update(JSON.stringify(keys.map(key => project[key] || null))).digest('hex').slice(0, 24);
}

export function flatRevision(project) {
  return createHash('sha256').update(JSON.stringify([project.original_image_url, project.generated_image_url])).digest('hex').slice(0, 24);
}

export function summary(project, access) {
  return { id: project.id, name: project.name, mode: project.trace_type, access, revision: revision(project), flatRevision: flatRevision(project),
    stages: Object.fromEntries(Object.entries(stages).map(([stage, key]) => [stage, Boolean(project[key] && project[key] !== 'REFUNDED')])) };
}
export async function desktopProject(user, id, required) {
  const result = await getProjectAccess(user.id, id, { required });
  return ADOBE_PROJECT_TYPES.includes(result.project?.trace_type) ? result : null;
}

export async function desktopHome(user, vela) {
  const cutoff = new Date(Date.now() - PROJECT_RETENTION_MS).toISOString();
  const [profile, own, shared] = await Promise.all([
    adminSupabase.from('profiles').select('credits').eq('id', user.id).maybeSingle(),
    adminSupabase.from('projects').select('id,name,trace_type,updated_at,' + keys.join(',')).eq('user_id', user.id)
      .in('trace_type', ADOBE_PROJECT_TYPES).gt('created_at', cutoff).order('updated_at', { ascending: false }).limit(12),
    adminSupabase.from('project_collaborators').select('project_id,role').eq('user_id', user.id).limit(30),
  ]);
  if (profile.error || own.error || shared.error) return failure(503, 'Could not load your projects.');
  const recent = own.data.map(project => ({ project, role: 'owner' }));
  const roles = new Map(shared.data.map(item => [item.project_id, item.role]));
  if (roles.size) {
    const result = await adminSupabase.from('projects').select('id,name,trace_type,updated_at,' + keys.join(','))
      .in('id', [...roles.keys()]).in('trace_type', ADOBE_PROJECT_TYPES).gt('created_at', cutoff)
      .order('updated_at', { ascending: false }).limit(12);
    if (result.error) return failure(503, 'Could not load your shared projects.');
    for (const project of result.data) if (!recent.some(item => item.project.id === project.id)) {
      recent.push({ project, role: roles.get(project.id) });
    }
  }
  return Response.json({
    account: { email: user.email, credits: profile.data?.credits ?? 0 },
    capabilities: { resolutions: EXTRACTION_RESOLUTIONS, defaultResolution: DEFAULT_EXTRACTION_RESOLUTION, vela,
      costs: { removeBg: CREDIT_COST.removeBg, extend: CREDIT_COST.extend, artworkEdit: CREDIT_COST.artworkEdit } },
    recent: recent.sort((a, b) => Date.parse(b.project.updated_at) - Date.parse(a.project.updated_at))
      .slice(0, 12).map(({ project, role }) => summary(project, role)),
  });
}

export async function createUpload(user, { fileName, contentType, size }) {
  if (typeof fileName !== 'string' || !['image/png', 'image/jpeg', 'image/webp'].includes(contentType)) {
    return failure(415, 'Choose a PNG, JPEG or WebP reference.');
  }
  if (!Number.isSafeInteger(size) || size < 1 || size > DEFAULT_MAX_IMAGE_BYTES) {
    return failure(413, 'This reference is too large to upload.');
  }
  const key = 'users/' + user.id + '/desktop_' + randomUUID() + '_' + sanitizeUploadFileName(fileName);
  return Response.json(await getUploadUrl(key, contentType));
}

export function ownsAsset(project, user, url) {
  return Boolean(url && url !== 'REFUNDED' && [user.id, project.user_id].some(userId =>
    isOwnedStorageUrl(url, { userId, projectId: project.id })));
}

export async function updateReference(user, project, input) {
  if (!ownsAsset(project, user, project.original_image_url)) return failure(403, 'This reference is unavailable.');
  if (!['crop', 'erase'].includes(input.kind)) return failure(400, 'Choose a source edit.');
  const { buffer } = await fetchStoredAsset(project.original_image_url, { maxBytes: DEFAULT_MAX_IMAGE_BYTES, timeoutMs: 40_000 });
  const { data, info: { width, height } } = await sharp(buffer, { limitInputPixels: 40_000_000 })
    .rotate().ensureAlpha().png().toBuffer({ resolveWithObject: true });
  const image = sharp(data);
  if (input.kind === 'crop') {
    const region = cropPixels(input.region, width, height);
    if (!region) return failure(400, 'Select a valid crop region.');
    image.extract(region);
  } else {
    const mask = eraseMask(input.strokes, width, height);
    if (!mask) return failure(400, 'Draw a valid erase region.');
    image.composite([{ input: Buffer.from(mask), blend: 'dest-out' }]);
  }
  const edited = await image.png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
  if (edited.length > DEFAULT_MAX_IMAGE_BYTES) return failure(413, 'The edited reference is too large. Use a tighter crop or a smaller source.');
  const url = await uploadToR2(edited, 'projects/' + project.id + '/desktop_' + input.kind + '_' + randomUUID() + '.png', 'image/png');
  if (!(await desktopProject(user, project.id, 'edit'))) return failure(403, 'You no longer have edit access.');
  let query = adminSupabase.from('projects').update({
    original_image_url: url, generated_image_url: null, upscaled_image_url: null, svg_url: null,
    zip_url: null, zip_signature: null, zip_generated_at: null,
  }).eq('id', project.id);
  for (const key of keys) query = project[key] == null ? query.is(key, null) : query.eq(key, project[key]);
  const saved = await query.select('id').maybeSingle();
  if (saved.error) return failure(503, 'Could not save the reference edit.');
  return saved.data ? Response.json({ success: true }) : failure(409, 'The artwork changed. Refresh the project before editing.');
}
