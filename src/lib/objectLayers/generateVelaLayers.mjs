import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { requestVelaImage, VELA_REFERENCE_MAX_BYTES } from '../localOpenAiExtraction.mjs';
import { readTransparentComposition } from './transparentComposition.mjs';
import { backgroundRemovedSheetFormat, generateWhiteComposition, packedBackgroundRemovedSheetFormat, readBackgroundRemovedComposition,
  readRegisteredWhiteComposition, readWhiteComposition, registeredWhiteSheetFormat, repairWhiteComposition, whiteSheetFormat } from './whiteComposition.mjs';
import { generateObjectFrame } from './objectFrame.mjs';
import { removeFrameBackground } from './removeFrameBackground.mjs';
import { restoreSavedComposition } from './restoreSavedComposition.mjs';

const artworkLayoutMismatch = message => message?.startsWith('VELA changed the artwork layout');
const canRestoreSavedComposition = message => artworkLayoutMismatch(message) || message?.startsWith('Background Remover dropped part of an object');

// Only the transport encoding changes. Registration always uses the saved HD pixels.
export async function prepareLayerReference(input) {
  if (input.image.length <= VELA_REFERENCE_MAX_BYTES) return input;
  for (const settings of [{ lossless: true }, { quality: 96 }, { quality: 86 }, { quality: 70 }]) {
    const image = await sharp(input.image).webp(settings).toBuffer();
    if (image.length <= VELA_REFERENCE_MAX_BYTES) {
      return { ...input, image, mime: 'image/webp', filename: 'artwork.webp' };
    }
  }
  throw new Error('The HD artwork could not fit the VELA upload limit at its current dimensions.');
}

export async function generateVelaLayers({ store, projectId, job, token, apiKey, originalLayout, reuseAttempt, repairAttempt,
  send = requestVelaImage, removeBackground }) {
  const source = await store.source(projectId, job.id);
  const remove = removeBackground ?? removeFrameBackground;
  const backgroundOptions = attempt => ({
    removeBackground: remove,
    savedCutout: () => store.backgroundCutout(projectId, job.id, attempt),
    saveCutout: (cutout, valid) => store.saveBackgroundCutout(projectId, job.id, token, attempt, cutout, valid),
  });
  if (reuseAttempt) {
    const request = (await store.generationLog(projectId, job.id)).find(entry => entry.attempt === reuseAttempt)?.request;
    const packedLayout = request?.sheetFormat === packedBackgroundRemovedSheetFormat;
    if (!packedLayout && canRestoreSavedComposition(job.message)) {
      const restored = await restoreSavedComposition(store, projectId, job, source);
      if (restored) return store.finishObjectFrame(projectId, job.id, token, restored);
    }
    const sheet = await store.generatedSheet(projectId, job.id, reuseAttempt);
    const readers = { [backgroundRemovedSheetFormat]: readBackgroundRemovedComposition,
      [packedBackgroundRemovedSheetFormat]: readBackgroundRemovedComposition,
      [registeredWhiteSheetFormat]: readRegisteredWhiteComposition, [whiteSheetFormat]: readWhiteComposition };
    const readSheet = readers[request?.sheetFormat] ?? readTransparentComposition;
    let canRepair = false;
    try {
      const parts = await readSheet(source, sheet, { ...backgroundOptions(reuseAttempt), grid: request?.grid, packedLayout,
        ...(packedLayout && { saveRepairDraft: () => { canRepair = true; } }) });
      return store.finishObjectFrame(projectId, job.id, token, parts);
    } catch (error) {
      if (canRepair && error.status === 422) error.repairAttempt = reuseAttempt;
      throw error;
    }
  }
  async function edit(options) {
    const inputs = await Promise.all(options.inputs.map(prepareLayerReference));
    await store.beginGeneration(projectId, job.id, token, {
      provider: 'openai', endpoint: 'POST /v1/images/edits', model: options.model,
      prompt: options.prompt, settings: options.settings, layout: repairAttempt ? 'repair' : originalLayout ? 'original' : 'objects',
      ...(repairAttempt && { repairOf: repairAttempt }),
      ...(options.sheetFormat && { sheetFormat: options.sheetFormat }),
      inputs: inputs.map(({ image, mime, filename }) => ({
        filename, mime, bytes: image.length, sha256: createHash('sha256').update(image).digest('hex'),
      })),
    });
    let result;
    try { result = await send({ ...options, inputs }); }
    catch (error) {
      await store.finishGeneration(job.id, token, {
        status: error.httpStatus ? 'provider_error' : 'no_provider_response',
        requestId: error.requestId ?? null, httpStatus: error.httpStatus ?? null, message: error.message,
        transportCode: error.cause?.cause?.code ?? error.cause?.code ?? null,
      });
      throw error;
    }
    // Preserve the raw provider output even when registration fails later.
    await store.finishGeneration(job.id, token, { status: 'image_received', requestId: result.requestId,
      httpStatus: result.httpStatus, usage: result.usage }, result.buffer);
    return result;
  }
  if (repairAttempt) {
    let draft;
    const sheet = await store.generatedSheet(projectId, job.id, repairAttempt);
    const cutout = await store.backgroundCutout(projectId, job.id, repairAttempt);
    if (!cutout) throw new Error('The saved cutouts are unavailable. Regenerate the layers.');
    try {
      const parts = await readBackgroundRemovedComposition(source, sheet, {
        packedLayout: true, savedCutout: () => cutout,
        removeBackground: () => { throw new Error('Use the saved cutouts for a repair.'); },
        saveRepairDraft: candidate => { draft = candidate; },
      });
      return store.finishObjectFrame(projectId, job.id, token, parts);
    } catch (error) {
      if (error.status !== 422 || !draft) throw error;
    }
    const previousRepair = (await store.generationLog(projectId, job.id)).find(entry => entry.request.repairOf === repairAttempt);
    const savedSheet = previousRepair?.hasSheet ? await store.generatedSheet(projectId, job.id, previousRepair.attempt) : null;
    const parts = await repairWhiteComposition(source, draft, {
      apiKey, model: job.model, edit, ...backgroundOptions(savedSheet ? previousRepair.attempt : token), savedSheet,
    });
    return store.finishObjectFrame(projectId, job.id, token, parts);
  }
  const generate = originalLayout ? generateWhiteComposition : generateObjectFrame;
  let canRepair = false;
  let parts;
  try {
    parts = await generate(source, { apiKey, model: job.model, edit,
      ...(originalLayout ? { ...backgroundOptions(token), retryLayout: artworkLayoutMismatch(job.message),
        saveRepairDraft: () => { canRepair = true; } } : { removeBackground }) });
  } catch (error) {
    if (canRepair && error.status === 422) error.repairAttempt = token;
    throw error;
  }
  return store.finishObjectFrame(projectId, job.id, token, parts);
}
