import { enforceRateLimit } from '@/lib/rateLimit';
import { artworkExportName } from '@/lib/artworkExport.mjs';
import { objectProject, errorResponse } from '@/lib/objectLayers/request';
import { artworkResponse } from '@/lib/objectLayers/artworkResponse.mjs';
import { jobStore } from '@/lib/objectLayers/workspaceStore';
import { layerError } from '@/lib/objectLayers/review.mjs';
import { readRaster, readOwners } from '@/lib/objectLayers/raster.mjs';
import { buildObjectPsd, buildSheetPsd, buildUpscaledSheetPsd } from '@/lib/objectLayers/photoshop.mjs';
import { sheetOutputScale } from '@/lib/objectLayers/sheetOutput.mjs';

export const runtime = 'nodejs';
export const maxDuration = 300;

export async function POST(request) {
  let admission;
  try {
    const { project, params, user } = await objectProject(request);
    const store = jobStore(project.id), id = params.get('job'), revision = Number(params.get('revision'));
    const job = await store.get(project.id, id);
    if (job.state !== 'ready' || job.revision !== revision) throw layerError('Save the current review before exporting.', 409);
    const scale = params.get('resolution') === 'output' ? sheetOutputScale(job) : 1;
    let buffer = await store.cachedExport(project.id, id, revision, scale);
    if (!buffer) {
      admission = await enforceRateLimit({ feature: 'psd', identifier: user.id, work: project.id });
      if (!admission.success) return admission.response;
      const assets = await store.assets(project.id, id, scale > 1);
      if (assets.job.revision !== revision) throw layerError('Save the current review before exporting.', 409);
      if (scale > 1) {
        buffer = await buildUpscaledSheetPsd(assets, scale);
      } else {
        const { source, owners, backdrop, parts } = assets;
        const document = { raster: await readRaster(source), objects: job.objects, review: job.review };
        buffer = parts ? await buildSheetPsd({ ...document, parts }) :
          await buildObjectPsd({ ...document, owners: await readOwners(owners), backdrop });
      }
      await store.cacheExport(project.id, id, revision, buffer, scale);
    }
    const filename = artworkExportName(project.name) + '_Object_Layers.psd';
    return artworkResponse(buffer, { headers: {
      'Content-Type': 'application/vnd.adobe.photoshop',
      'Content-Disposition': 'attachment; filename="' + filename + '"',
      'Cache-Control': 'private, no-store',
    } });
  } catch (error) { return errorResponse(error); }
  finally { await admission?.finish?.(); }
}
