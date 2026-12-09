import sharp from 'sharp';
import { adminSupabase } from '@/lib/supabase';
import { artworkExportName } from '@/lib/artworkExport.mjs';
import { fetchStoredAsset } from '@/lib/storageDownload';
import { DEFAULT_MAX_UPSCALED_IMAGE_BYTES, DEFAULT_MAX_SVG_BYTES, DEFAULT_MAX_ZIP_BYTES } from '@/lib/ssrf';
import { adobePluginsEnabled, UUID } from '@/lib/adobe/config.mjs';
import { callHandler } from '@/lib/adobe/handlers';
import { desktopProject, ownsAsset, revision, stages } from '@/lib/adobe/projects';
import { authenticateDesktop, failure } from '@/lib/adobe/session';

export const runtime = 'nodejs';
export const maxDuration = 300;
const mime = { svg: 'image/svg+xml', psd: 'application/vnd.adobe.photoshop', zip: 'application/zip' };

export async function GET(request) {
  try {
    if (!adobePluginsEnabled() || !adminSupabase) return failure(503, 'Syncraft for Adobe is unavailable.');
    const { user, response } = await authenticateDesktop(request, 'asset', 50);
    if (response) return response;
    const params = new URL(request.url).searchParams;
    const id = params.get('id');
    const kind = params.get('kind');
    if (!UUID.test(id || '')) return failure(400, 'Invalid project.');
    const result = await desktopProject(user, id, kind === 'preview' ? 'view' : 'edit');
    if (!result) return failure(404, 'Project unavailable.');
    const { project } = result;
    if (params.get('revision') !== revision(project)) return failure(409, 'Refresh the project to use the current artwork.');
    if (kind === 'png' || kind === 'jpg') {
      const raster = await callHandler(request, user, 'raster', { projectId: id, format: kind });
      if (!raster.ok) return raster;
      const latest = await desktopProject(user, id, 'edit');
      return latest && revision(latest.project) === params.get('revision') ? raster : failure(409, 'The artwork changed during export.');
    }
    let url;
    if (kind === 'preview') {
      const stage = params.get('stage');
      if (Object.hasOwn(stages, stage)) url = project[stages[stage]];
      else if (stage === 'edit' && result.access !== 'view') {
        const response = await callHandler(request, user, 'edit-status', { projectId: id });
        if (!response.ok) return response;
        const edits = await response.json();
        url = [edits.candidate, ...(edits.versions || [])].find(item => item?.id === params.get('edit'))?.imageUrl;
      }
    } else if (kind === 'svg') {
      url = project.svg_url;
    } else if (kind === 'psd' || kind === 'zip') {
      const prepared = await callHandler(request, user, kind, { projectId: id, ...(kind === 'zip' && { format: 'all' }) });
      if (!prepared.ok) return prepared;
      const data = await prepared.json();
      url = kind === 'psd' ? data.psdUrl : data.zipUrl;
      const refreshed = await desktopProject(user, id, 'edit');
      if (!refreshed || revision(refreshed.project) !== params.get('revision')) return failure(409, 'The artwork changed during export.');
    } else {
      return failure(400, 'Choose a supported format.');
    }
    if (!ownsAsset(project, user, url)) return failure(404, 'This artwork is unavailable.');
    const svg = kind === 'svg' || (kind === 'preview' && params.get('stage') === 'vector');
    const { buffer } = await fetchStoredAsset(url, {
      maxBytes: svg ? DEFAULT_MAX_SVG_BYTES : kind === 'zip' ? DEFAULT_MAX_ZIP_BYTES : DEFAULT_MAX_UPSCALED_IMAGE_BYTES,
      timeoutMs: 90_000,
    });
    const output = kind === 'preview' ? await sharp(buffer, { limitInputPixels: 40_000_000 })
      .rotate().resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true }).png().toBuffer() : buffer;
    const headers = { 'Content-Type': mime[kind] || 'image/png', 'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff' };
    if (kind !== 'preview') headers['Content-Disposition'] = 'attachment; filename="' + artworkExportName(project.name) + '.' + kind + '"';
    return new Response(output, { headers });
  } catch (error) {
    console.error('[Adobe asset]', error?.code || error?.name);
    return failure(503, 'Could not load this artwork. Try again from your project.');
  }
}
