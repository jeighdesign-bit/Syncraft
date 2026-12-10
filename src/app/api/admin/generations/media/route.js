import { createHash } from 'node:crypto';
import { adminSupabase } from '@/lib/supabase';
import { authenticateGalleryRequest } from '@/lib/adminGalleryAuth';
import { PROJECT_RETENTION_MS } from '@/lib/projectAccess';
import {
  HISTORY_FIELDS, SEPARATE_ART_HISTORY_TOOL, isHistoryId, historyExpiry, outputImage,
  createHistoryPreviewCache, createHistoryWorkLimiter, separateArtHistoryQuery, hasSeparateArtResult,
} from '@/lib/adminGenerationHistory.mjs';
import { jobStore } from '@/lib/objectLayers/workspaceStore';
import { layerOutputDocument, renderToolSource } from '@/lib/objectLayers/photoshop.mjs';
import { artworkResponse } from '@/lib/objectLayers/artworkResponse.mjs';
import { fetchStoredAsset } from '@/lib/storageDownload';
import { isOwnedStorageUrl, validateUrlForSSRF, getAllowedStorageHosts } from '@/lib/ssrf';
import { MAX_NATIVE_4K_BYTES } from '@/lib/extractionResolution.mjs';

export const runtime = 'nodejs';
export const maxDuration = 60;
const previews = createHistoryPreviewCache();
const runPreview = createHistoryWorkLimiter(2);
const fail = (message, status) => Response.json({ error: message }, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(request) {
  try {
    const auth = await authenticateGalleryRequest(request);
    if (!auth.user) return fail(auth.error, auth.status);
    const params = new URL(request.url).searchParams;
    const id = params.get('id');
    const kind = params.get('kind') || 'output';
    const size = params.get('size') || 'thumb';
    const tool = params.get('tool') || '';
    const separate = tool === SEPARATE_ART_HISTORY_TOOL;
    const part = params.get('part');
    if (!isHistoryId(id) || (tool && !separate) || !['thumb', 'preview', 'full'].includes(size) ||
        !['input', 'output', ...(separate ? ['layer'] : [])].includes(kind) || (kind !== 'layer' && part != null) ||
        (kind === 'layer' && (!/^\d+$/.test(part == null ? '' : Number(part)) || !Number.isSafeInteger(Number(part))))) {
      return fail('Invalid image request.', 400);
    }

    const now = Date.now();
    let expiresAt, identity, loadImage;
    if (separate) {
      const cutoff = new Date(now - PROJECT_RETENTION_MS).toISOString();
      const { data: entry, error } = await separateArtHistoryQuery(adminSupabase, cutoff).eq('id', id).maybeSingle();
      if (error) throw error;
      if (!hasSeparateArtResult(entry, now, PROJECT_RETENTION_MS)) return fail('Result not found or expired.', 404);
      const projectId = entry.project.id, jobId = entry.version_id;
      const store = jobStore(projectId);
      const job = await store.get(projectId, jobId);
      if (job.state !== 'ready') return fail('Result not found or expired.', 404);
      expiresAt = historyExpiry(entry.project, PROJECT_RETENTION_MS);
      identity = 'separate-art:' + jobId + ':' + job.revision + ':' + (part || '');
      loadImage = async () => {
        if (kind === 'input') return store.source(projectId, jobId);
        if (kind === 'layer') return store.layerImage(projectId, jobId, Number(part));
        const assets = await store.assets(projectId, jobId);
        if (assets.job.revision !== job.revision)
          throw Object.assign(new Error('Artwork changed during preview'), { status: 409 });
        return renderToolSource(await layerOutputDocument(assets, 1), 'composition', 1, { allowEmpty: true });
      };
    } else {
      const { data: project, error } = await adminSupabase.from('projects').select(HISTORY_FIELDS).eq('id', id).maybeSingle();
      if (error) throw error;
      expiresAt = historyExpiry(project, PROJECT_RETENTION_MS);
      if (!project || expiresAt <= now) return fail('Result not found or expired.', 404);
      const url = kind === 'input' ? project.original_image_url : outputImage(project);
      if (!url || !isOwnedStorageUrl(url, { userId: project.user_id, projectId: id }) || !(await validateUrlForSSRF(url, { allowedHosts: getAllowedStorageHosts() }))) return fail('Image unavailable.', 404);
      identity = url;
      loadImage = async () => {
        const asset = await fetchStoredAsset(url, { maxBytes: MAX_NATIVE_4K_BYTES, timeoutMs: 25_000, maxAttempts: 1, signal: AbortSignal.any([request.signal, AbortSignal.timeout(35_000)]), allowedContentTypes: ['image/'] });
        if (!asset.response.ok) throw new Error('Image unavailable');
        return asset.buffer;
      };
    }

    const key = createHash('sha256').update([id, kind, size, identity].join(':')).digest('hex');
    let result = size !== 'full' ? previews.get(key) : null;
    if (!result) result = await runPreview(async () => {
      request.signal.throwIfAborted();
      const existing = size !== 'full' ? previews.get(key) : null;
      if (existing) return existing;
      if (expiresAt <= Date.now()) throw Object.assign(new Error('Result expired'), { status: 404 });
      const bytes = await loadImage();
      request.signal.throwIfAborted();
      const sharp = (await import('sharp')).default;
      const image = sharp(bytes, { limitInputPixels: 40_000_000 }).timeout({ seconds: 20 });
      const metadata = await image.metadata();
      if (!['png', 'jpeg', 'webp', 'avif', 'gif'].includes(metadata.format)) throw new Error('Unsupported image');
      let value;
      if (size === 'full') value = { body: bytes, mime: `image/${metadata.format}` };
      else {
        const edge = size === 'thumb' ? 320 : 1200;
        value = { body: await image.rotate().resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true }).webp({ quality: size === 'thumb' ? 62 : 85, effort: 1 }).toBuffer(), mime: 'image/webp' };
        previews.set(key, value, Math.min(expiresAt, Date.now() + 5 * 60_000));
      }
      return value;
    });
    if (expiresAt <= Date.now()) return fail('Result expired.', 404);
    const headers = {
      'Content-Type': result.mime, 'X-Content-Type-Options': 'nosniff',
      'Cache-Control': size === 'full' ? 'private, no-store' : `private, max-age=${Math.max(0, Math.min(300, Math.floor((expiresAt - Date.now()) / 1000)))}, must-revalidate`,
      Vary: 'Cookie, Authorization',
    };
    if (separate && size === 'full') return artworkResponse(result.body, { headers });
    return new Response(result.body, { headers });
  } catch (error) {
    console.warn('[Admin history preview] Unavailable:', error.code || error.name || 'Error');
    return fail('Image unavailable or removed.', [404, 409, 429].includes(error.status) ? error.status : 503);
  }
}
