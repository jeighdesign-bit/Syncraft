import { after } from 'next/server';
import sharp from 'sharp';
import { enforceRateLimit } from '@/lib/rateLimit';
import { chargeCreditsVerified, markCreditTransaction, refundCreditVerified } from '@/lib/creditLedger';
import { adminSupabase } from '@/lib/supabase';
import { artworkExportName, artworkImageFormat } from '@/lib/artworkExport.mjs';
import { encodeArtworkImage } from '@/lib/artworkExportServer';
import { layerOutputDocument, renderToolSource } from '@/lib/objectLayers/photoshop.mjs';
import { projectExpiresAt } from '@/lib/projectAccess';
import { fetchStoredAsset } from '@/lib/storageDownload';
import { DEFAULT_MAX_UPSCALED_IMAGE_BYTES, isOwnedStorageUrl, responseToLimitedBuffer } from '@/lib/ssrf';
import { jobStore } from '@/lib/objectLayers/workspaceStore';
import { layerError, needsFreshVelaSheet, rasterChoices, VELA_DESIGN_VERSION } from '@/lib/objectLayers/review.mjs';
import { getSeparateArtSettings } from '@/lib/objectLayers/settings.mjs';
import { normalizeSource, previewImages, readOwners } from '@/lib/objectLayers/raster.mjs';
import { objectProject, errorResponse } from '@/lib/objectLayers/request';
import { artworkResponse } from '@/lib/objectLayers/artworkResponse.mjs';
import { isLocalOpenAiRequest, localOpenAiModel, readLocalOpenAiKey } from '@/lib/localOpenAiExtraction.mjs';
import { generateVelaLayers } from '@/lib/objectLayers/generateVelaLayers.mjs';
import { generateNanoBananaLayers, NANO_BANANA_LAYER_MODEL, LEGACY_FAL_LAYER_MODEL } from '@/lib/objectLayers/nanoBananaLayers.mjs';
import { frameSavedObjects } from '@/lib/objectLayers/objectFrame.mjs';
import { upgradeRecoveredDesign } from '@/lib/objectLayers/upgradeRecoveredDesign.mjs';
import { upgradePackedBackdrop, upgradeBackgroundObjects } from '@/lib/objectLayers/registeredObjects.mjs';
import { sheetPreview } from '@/lib/objectLayers/sheetAssets.mjs';
import { renderSheetImage, sheetOutputScale, sheetPartBounds } from '@/lib/objectLayers/sheetOutput.mjs';

export const runtime = 'nodejs';
export const maxDuration = 300;

function separationModel(velaPro) {
  return velaPro ? NANO_BANANA_LAYER_MODEL : localOpenAiModel();
}

function separationCreditsError(creditCost) {
  return layerError('Separate Art requires ' + creditCost + ' credits. Add credits to continue.', 403);
}

export async function GET(request) {
  try {
    const { project, params } = await objectProject(request);
    const store = jobStore(project.id), id = params.get('job');
    const output = params.get('resolution') === 'output';
    if (!id) {
      const sources = rasterChoices(project).map(({ key, label }) => ({ key, label }));
      const standalone = sources.some(({ key }) => key === 'original');
      const jobs = await store.list(project.id, { upscaledOnly: !standalone && sources.length > 0 });
      const { velaPro, creditCost } = getSeparateArtSettings();
      return Response.json({ name: project.name, trace_type: project.trace_type, standalone, separationModel: separationModel(velaPro),
        separationVelaPro: velaPro, separationCreditCost: creditCost, sources, jobs });
    }
    if (params.get('view') === 'activity') return Response.json((await store.generationLog(project.id, id)).reverse().map(entry => ({
      attempt: entry.attempt, time: entry.startedAt,
      type: entry.hasSheet || entry.response?.status === 'layers_received' ? 'success'
        : entry.response?.message ? 'error' : 'system',
      text: entry.hasSheet || entry.response?.status === 'layers_received' ? 'The provider returned the separated artwork.'
        : entry.response?.message || 'Layer generation requested.',
    })), { headers: { 'Cache-Control': 'private, no-store' } });
    if (params.get('view') === 'generation-log') return Response.json(await store.generationLog(project.id, id), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
    if (params.get('view') === 'generated-sheet') return artworkResponse(await store.generatedSheet(project.id, id, params.get('attempt') || ''), {
      headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
    });
    if (params.get('view') === 'source') return artworkResponse(await store.source(project.id, id), {
      headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store' },
    });
    if (params.get('view') === 'thumbnail') {
      const image = await sharp(await store.source(project.id, id)).resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
      return artworkResponse(image, { headers: { 'Content-Type': 'image/png' } });
    }
    if (params.get('view') === 'layer') {
      const part = params.get('part');
      if (!/^\d+$/.test(part ?? '') || !Number.isSafeInteger(Number(part))) throw layerError('Choose a valid layer.', 400);
      const partId = Number(part);
      const job = output ? await store.get(project.id, id) : null;
      const scale = job ? sheetOutputScale(job) : 1;
      let image = await store.layerImage(project.id, id, partId, scale > 1);
      if (scale > 1) {
        const object = job.objects.find(item => item.id === partId);
        const bounds = sheetPartBounds(object, scale);
        image = await renderSheetImage(image, bounds.width, bounds.height, object);
      }
      return artworkResponse(image, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store' } });
    }
    if (params.get('view') === 'preview') {
      if (output || params.get('resolution') === 'native') {
        const job = await store.get(project.id, id);
        if (job.state !== 'ready') throw layerError('Finish separating this version first.', 409);
        if (job.engine === 'vela') {
          const scale = output ? sheetOutputScale(job) : 1;
          const parts = job.objects.map(part => sheetPartBounds(part, scale));
          return Response.json({ width: job.width * scale, height: job.height * scale, outputScale: scale, parts });
        }
      }
      const { source, owners, backdrop, job, parts } = await store.assets(project.id, id);
      if (parts) return Response.json(await sheetPreview(source, parts, job.width, job.height));
      return Response.json(await previewImages(source, await readOwners(owners), job.width, job.height, backdrop));
    }
    return Response.json(await store.get(project.id, id));
  } catch (error) { return errorResponse(error); }
}

async function loadSource(request, project, kind) {
  if (kind === 'attached') {
    const limit = 48 * 1024 * 1024;
    if (Number(request.headers.get('content-length')) > limit) throw layerError('The attached image exceeds 48 MB.', 413);
    try { return await responseToLimitedBuffer(request, limit); }
    catch { throw layerError('Could not read the attachment within the 48 MB limit.', 413); }
  }
  const choice = rasterChoices(project).find(source => source.key === kind);
  const sourceError = kind === 'original'
    ? 'Could not open the uploaded artwork.'
    : 'The saved upscaled artwork is unavailable. Open the project and retry the upscale.';
  if (!choice || !isOwnedStorageUrl(choice.url, { projectId: project.id, userId: project.user_id })) {
    throw layerError(sourceError, 409);
  }
  try {
    const { buffer, response } = await fetchStoredAsset(choice.url, {
      maxBytes: DEFAULT_MAX_UPSCALED_IMAGE_BYTES, timeoutMs: 30_000, allowedContentTypes: ['image/'],
    });
    if (!response.ok) throw new Error('Missing source');
    return buffer;
  } catch { throw layerError(sourceError, 409); }
}

export async function POST(request) {
  let admission;
  function schedule(work) {
    const slot = admission;
    after(async () => {
      try { await work(); } finally { await slot?.finish?.(); }
    });
    admission = null;
  }
  try {
    const { project, params, user } = await objectProject(request);
    const action = params.get('action');
    if (!['prepare', 'separate', 'upgrade-design', 'object-frame', 'export-image'].includes(action)) throw layerError('Unknown artwork action.', 400);
    const limit = await enforceRateLimit({ namespace: 'object-layers:' + action, identifier: user.id, max: 12, window: '5 m', windowMs: 300_000 });
    if (!limit.success) return limit.response;
    const store = jobStore(project.id);
    if (action === 'export-image') {
      let format;
      try { format = artworkImageFormat(params.get('format')); } catch { throw layerError('Choose PNG or JPEG.', 400); }
      const job = await store.get(project.id, params.get('job'));
      const ready = job.state === 'ready';
      const revision = params.get('revision');
      if (revision !== (ready ? String(job.revision) : null)) throw layerError('The artwork changed. Try exporting again.', 409);
      let png;
      if (ready) {
        const scale = sheetOutputScale(job);
        const assets = await store.assets(project.id, job.id, scale > 1);
        if (assets.job.revision !== job.revision) throw layerError('The artwork changed. Try exporting again.', 409);
        png = await renderToolSource(await layerOutputDocument(assets, scale), 'composition', scale, { allowEmpty: true });
      } else {
        png = await store.source(project.id, job.id);
      }
      return artworkResponse(await encodeArtworkImage(png, format), { headers: {
        'Content-Type': format === 'jpg' ? 'image/jpeg' : 'image/png',
        'Content-Disposition': 'attachment; filename="' + artworkExportName(project.name) + '.' + format + '"',
        'Cache-Control': 'private, no-store',
      } });
    }
    if (action === 'upgrade-design') {
      const job = await upgradeRecoveredDesign(store, project.id, params.get('job'));
      await upgradePackedBackdrop(store, project.id, job.id);
      return Response.json(await upgradeBackgroundObjects(store, project.id, job.id));
    }
    const { velaPro, creditCost } = getSeparateArtSettings();
    const model = separationModel(velaPro);
    const originalLayout = params.get('layout') !== 'objects';
    const expires = projectExpiresAt(project).getTime();
    if (rasterChoices(project).some(({ key }) => key !== 'original')) {
      const newSource = action === 'prepare' && params.get('source') !== 'saved';
      const isHD = newSource ? params.get('source') === 'upscaled' : await store.usesUpscaledSource(project.id, params.get('job'));
      if (!isHD) throw layerError('Open the upscaled artwork to generate layers for this project.', 409);
    }
    if (action === 'object-frame') {
      const parent = await store.get(project.id, params.get('job'));
      if (parent.state !== 'ready' || parent.engine !== 'vela') throw layerError('Open a separated artwork first.', 409);
      const redraw = params.get('generate') === '1';
      if ((parent.objects[0]?.objectFrame || (originalLayout && parent.objects[0]?.originalLayout)) && !redraw) return Response.json(parent);
      const source = await store.source(project.id, parent.id);
      const size = await sharp(source).metadata();
      const draft = await store.prepare(project.id, originalLayout ? 'Original composition' : 'Object sheet', source, size.width, size.height, expires, redraw ? model : parent.model,
        (redraw ? 'generate-frame:' : 'arrange-frame:') + (originalLayout ? 'complete-objects:' : '') + parent.id);
      if (redraw) return Response.json(draft);
      const token = await store.claim(project.id, draft.id);
      if (token) {
        try {
          const { parts } = await store.assets(project.id, parent.id);
          const frame = await frameSavedObjects(source, parts, parent.label.endsWith('· Whole objects'), originalLayout);
          await store.finishObjectFrame(project.id, draft.id, token, frame);
        } catch (err) { await store.fail(project.id, draft.id, token, err.message); throw err; }
      }
      return Response.json(await store.get(project.id, draft.id));
    }
    if (action === 'prepare') {
      const kind = params.get('source');
      if (kind === 'saved') {
        return Response.json(await store.prepareFromSaved(project.id, params.get('job'), expires, model));
      }
      const bytes = await loadSource(request, project, kind);
      let source;
      try { source = await normalizeSource(bytes, { savedUpscale: kind === 'upscaled' }); }
      catch { throw layerError(kind === 'upscaled' ? 'Could not read the saved HD artwork.' : 'Choose a valid single flat image up to 16 megapixels.', 422); }
      const { width, height } = await sharp(source).metadata();
      const label = rasterChoices(project).find(s => s.key === kind)?.label || 'Attached artwork';
      const layoutKey = originalLayout ? 'complete-objects-v1' : 'object-frame-v1';
      return Response.json(await store.prepare(project.id, label, source, width, height, expires, model,
        kind === 'upscaled' ? layoutKey + ':upscaled' : layoutKey));
    }
    let job = await store.get(project.id, params.get('job'));
    if (job.engine !== 'vela') throw layerError('Prepare this artwork for separation first.', 409);
    if (job.state === 'running') return Response.json(job);

    if (velaPro) {
      if (job.state === 'ready') return Response.json(job);
      // Resume previously submitted fal jobs without starting a second paid generation.
      const resumeFal = job.model === LEGACY_FAL_LAYER_MODEL && job.resumeSeparation;
      if (job.model !== model && !resumeFal) {
        const source = await store.source(project.id, job.id);
        const size = await sharp(source).metadata();
        job = await store.prepare(project.id, job.label, source, size.width, size.height, expires, model, 'nano-banana-3:' + job.id);
      }
      const id = job.id;
      const staged = await store.hasStagedNativeLayers(project.id, id);
      const apiKey = resumeFal ? process.env.FAL_KEY : (process.env.SEPARATE_ART_GEMINI_API_KEY || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);
      if (!staged && !apiKey) throw layerError(resumeFal
        ? 'Configure the fal API key to resume this previous request.'
        : 'Configure the server-side Gemini API key to generate layers.', 503);
      if (!staged && !job.resumeSeparation) {
        const { data, error } = await adminSupabase.from('profiles').select('credits').eq('id', user.id).maybeSingle();
        if (error) throw layerError('Could not check your credit balance. Try again.', 503);
        if (!data || data.credits < creditCost) {
          return Response.json({ code: 'INSUFFICIENT_CREDITS', error: separationCreditsError(creditCost).message }, { status: 403 });
        }
      }
      if (!staged && !job.resumeSeparation) {
        admission = await enforceRateLimit({ feature: 'separate', identifier: user.id, work: id });
        if (!admission.success) return admission.response;
      }
      const token = await store.claim(project.id, id);
      if (token) schedule(async () => {
        try {
          if (!(await store.hasStagedNativeLayers(project.id, id))) {
            await generateNanoBananaLayers({ store, projectId: project.id, job, token, apiKey });
          }
          // The validated images are already durable. A billing retry reuses
          // both those files and the same ledger key for this artwork version.
          await store.get(project.id, id);
          const charge = await chargeCreditsVerified({
            userId: user.id, projectId: project.id, feature: 'separate_art', action: 'Separate Art',
            amount: creditCost, idempotencyKey: 'separate-art:' + id, metadata: { model: job.model, versionId: id },
          }).catch(error => {
            if (['INSUFFICIENT_CREDITS', 'PROFILE_NOT_FOUND'].includes(error.code)) throw separationCreditsError(creditCost);
            throw layerError('Could not confirm payment for these layers. Retry to open the saved result.', 503);
          });
          try {
            await store.publishNativeLayers(project.id, id, token);
          } catch (error) {
            if (error.status === 404) await refundCreditVerified({ chargeTransactionId: charge.transactionId,
              reason: 'Separate Art result expired before publication', action: 'Separate Art refund' });
            throw error;
          }
          await markCreditTransaction({ transactionId: charge.transactionId, status: 'succeeded' });
        } catch (error) {
          await store.fail(project.id, id, token, error?.status ? error.message : 'Could not finish the separation. Try again.');
        }
      });
      return Response.json(await store.get(project.id, id));
    }

    if (!isLocalOpenAiRequest(request)) throw layerError('VELA is unavailable in this environment.', 503);
    if (job.state === 'ready') {
      if (!(await store.generationLog(project.id, job.id)).some(entry => entry.hasSheet)) {
        throw layerError('VELA needs a prepared artwork version to generate new layers.', 409);
      }
      return Response.json(job);
    }
    const repairAttempt = originalLayout && job.state === 'failed' && params.get('repair') === '1' && job.repairAttempt;
    if (params.get('repair') === '1' && !repairAttempt) throw layerError('No object is available for a targeted retry.', 409);
    const reuseAttempt = !repairAttempt && originalLayout && job.state === 'failed' && !needsFreshVelaSheet(job) &&
      params.get('fresh') !== '1' && job.savedCompositionAttempt;
    const apiKey = reuseAttempt ? null : await readLocalOpenAiKey();
    if (!reuseAttempt && !model.endsWith('-sunburst')) throw layerError('Separate Artwork requires a configured Sunburst image model.', 503);
    if (!reuseAttempt && !apiKey) throw layerError('Configure the existing server-side VELA key to generate layers.', 503);
    if (!reuseAttempt && !repairAttempt && (job.design_version < VELA_DESIGN_VERSION || job.model !== model)) {
      job = await store.prepare(project.id, job.label, await store.source(project.id, job.id), job.width, job.height, expires, model,
        originalLayout ? 'complete-objects-v1' : 'object-frame-v1');
    }
    const id = job.id;
    if (!reuseAttempt) {
      admission = await enforceRateLimit({ feature: 'separate', identifier: user.id, work: id });
      if (!admission.success) return admission.response;
    }
    const token = await store.claim(project.id, id, { reassemble: Boolean(reuseAttempt) });
    if (token) schedule(async () => {
      try {
        await generateVelaLayers({ store, projectId: project.id, job, token, apiKey, originalLayout, reuseAttempt, repairAttempt });
      } catch (error) {
        const message = error?.message || 'Could not regenerate the object sheet.';
        const retryRepair = repairAttempt && (error?.status !== 422 || message.startsWith('Background Remover'));
        await store.fail(project.id, id, token, message, error?.repairAttempt || (retryRepair ? repairAttempt : null));
      }
    });
    return Response.json(await store.get(project.id, id));
  } catch (error) { return errorResponse(error); }
  finally { await admission?.finish?.(); }
}

export async function PATCH(request) {
  try {
    const { project, params } = await objectProject(request);
    const { rows, revision } = await request.json();
    return Response.json(await jobStore(project.id).save(project.id, params.get('job'), revision, rows));
  } catch (error) { return errorResponse(error); }
}
