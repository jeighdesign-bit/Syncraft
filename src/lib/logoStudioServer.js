import { adminSupabase } from '@/lib/supabase';
import { uploadToR2 } from '@/lib/cloudflare';
import { chargeCreditsVerified, refundCreditVerified, markCreditTransaction, recordProviderUsage } from '@/lib/creditLedger';
import { getProjectAccess, PROJECT_ACCESS } from '@/lib/projectAccess';
import { fetchWithSSRFProtection, getAllowedProviderHosts, getAllowedStorageHosts, isOwnedStorageUrl, DEFAULT_MAX_IMAGE_BYTES, DEFAULT_MAX_SVG_BYTES } from '@/lib/ssrf';
import { LOGO_ACTIVE, LOGO_BATCH_LIMIT, logoOperationCost, logoBatchCapacity, logoJobTimedOut, validateLogoOperation, logoReplacementText, buildLogoPrompt } from '@/lib/logoStudio.mjs';
import { generateRecraftLogo, validateLogoSvg } from '@/lib/logoRecraftServer';
import { nanoLogoPlan, logoFalFailure } from '@/lib/logoFal.mjs';
import { fal } from '@fal-ai/client';
import sharp from 'sharp';
import { signLogoState, verifyLogoState } from '@/lib/logoStudioIntegrity.mjs';
import { randomUUID } from 'node:crypto';
import { planLogoDirections } from './logoArtDirectorServer';
import { compileLogoDirection, logoCompilerVersion } from './logoPromptCompiler.mjs';
import { fitImageLogoToArtboard } from './logoArtboard.mjs';
import { logoVariationSource, applyLogoVariationStyle, planLogoVariation, compileLogoVariation } from './logoVariations.mjs';
import { logoVisualDirection } from './logoVisualDirection.mjs';
import { logoUsesNano } from './logoModelRouting.mjs';
import { prepareNanoLogoStyleReference } from './logoNanoTextServer.mjs';
import { RECRAFT_VECTORIZER_PRO, VECTORIZER_WORKSPACE } from './recraftVectorizer.mjs';

export function createLogoState(userId, projectId, jobs = [], tool = 'logo_studio') {
  const state = { tool, revision: 0, activity: 'idle', jobs };
  state.signature = signLogoState(state, userId, projectId, process.env.SUPABASE_SERVICE_ROLE_KEY);
  return state;
}

export async function accessibleLogoProject(userId, id, required = PROJECT_ACCESS.VIEW) {
  const { project, access } = await getProjectAccess(userId, id, { required });
  if (!['logo_studio', VECTORIZER_WORKSPACE].includes(project?.canvas_data?.tool)) throw new Error('Logo project not found or expired.');
  // The legacy projects table permits owner writes. Never trust billing IDs or
  // provider request IDs read from JSON unless the server signed that state.
  if (!verifyLogoState(project.canvas_data, project.user_id, id, process.env.SUPABASE_SERVICE_ROLE_KEY)) throw new Error('Logo project data could not be verified. Please start a new project.');
  return { project, access };
}

export async function ownedLogoProject(userId, id) {
  return (await accessibleLogoProject(userId, id, PROJECT_ACCESS.OWNER)).project;
}

// Revision compare-and-swap protects concurrent tabs and independent batch results.
// Reuses the existing project JSON column; no database migration is required.
export async function mutateLogoProject(userId, id, mutate) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const { project } = await accessibleLogoProject(userId, id, PROJECT_ACCESS.EDIT);
    const previous = project.canvas_data;
    const next = mutate(structuredClone(previous));
    if (!next) return project;
    next.revision = previous.revision + 1;
    next.activity = next.jobs.some(job => LOGO_ACTIVE.includes(job.status)) ? 'active' : 'idle';
    next.signature = signLogoState(next, project.user_id, id, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const cover = next.tool === VECTORIZER_WORKSPACE ? project.original_image_url
      : [...next.jobs].reverse().find(job => job.status === 'succeeded')?.url || project.original_image_url;
    const { data, error } = await adminSupabase.from('projects')
      .update({ canvas_data: next, original_image_url: cover })
      .eq('id', id).eq('user_id', project.user_id)
      .eq('canvas_data->>revision', String(previous.revision)).select('*').maybeSingle();
    if (error) throw new Error('Could not save your logo project.');
    if (data) return data;
  }
  throw new Error('This project is busy in another tab. Please try again.');
}

async function patchJob(userId, projectId, jobId, patch, expected) {
  return mutateLogoProject(userId, projectId, state => {
    const job = state.jobs.find(item => item.id === jobId);
    if (!job || (expected && !expected.includes(job.status))) return null;
    Object.assign(job, patch, { updatedAt: new Date().toISOString() });
    return state;
  });
}

const chargeKey = (projectId, id) => `logo-studio:${projectId}:${id}`;
async function findCharge(projectId, job) {
  const { data, error } = await adminSupabase.from('credit_logs').select('id,transaction_status,metadata')
    .eq('idempotency_key', chargeKey(projectId, job.id)).maybeSingle();
  if (error) throw new Error('Could not reconcile credits. Please retry.');
  return data || null;
}

async function failJob(userId, projectId, job, message, details = {}) {
  let project = await patchJob(userId, projectId, job.id, { ...details, status: 'refunding', error: message }, LOGO_ACTIVE);
  const current = project.canvas_data.jobs.find(item => item.id === job.id);
  if (current.status !== 'refunding') return project;
  const charge = await findCharge(projectId, current);
  const chargeId = charge?.id;
  // Credit logs are server-owned and authoritative even if an owner replays an
  // older, legitimately signed project snapshot through the legacy table API.
  if (charge?.transaction_status === 'succeeded') {
    const output = charge.metadata?.logoOutput;
    return patchJob(userId, projectId, job.id, output
      ? { status: 'succeeded', url: output.url, format: output.format, error: null }
      : { status: 'failed', error: 'This request was already completed. Start a new operation.' }, ['refunding']);
  }
  if (chargeId) {
    const refund = await refundCreditVerified({ chargeTransactionId: chargeId, reason: message, action: 'Logo Studio refund' });
    if (!refund.refunded) throw new Error('Credit refund is pending. Please reopen this project to retry.');
  }
  return patchJob(userId, projectId, job.id, { status: 'failed', error: `${message}${chargeId ? ' Credits refunded.' : ''}` }, ['refunding']);
}

async function saveOutput(userId, projectId, job, url, format) {
  const { response, buffer } = await fetchWithSSRFProtection(url, {
    allowedHosts: getAllowedProviderHosts(), timeoutMs: 30_000,
    maxBytes: format === 'svg' ? DEFAULT_MAX_SVG_BYTES : DEFAULT_MAX_IMAGE_BYTES,
    allowedContentTypes: format === 'svg' ? ['image/svg+xml', 'text/plain', 'application/octet-stream'] : ['image/'],
  });
  if (!response.ok) throw new Error('The provider output could not be downloaded.');
  let output = buffer;
  if (format === 'svg') {
    validateLogoSvg(buffer);
    const svg = buffer.toString('utf8');
    if (!/<svg\b/i.test(svg) || !/<(?:path|polygon|circle|rect|ellipse|polyline)\b/i.test(svg)
      || /<(?:script|foreignObject|image)\b|\bon\w+\s*=|(?:href\s*=\s*["']\s*(?:https?:|data:|javascript:))|<!ENTITY|<!DOCTYPE/i.test(svg)) {
      throw new Error('The vector output was invalid. Please try again.');
    }
  } else {
    output = await sharp(buffer, { limitInputPixels: 25_000_000 }).png().toBuffer();
    if (job.operation === 'generate' && job.mode === 'image') output = await fitImageLogoToArtboard(output);
  }
  const savedUrl = await uploadToR2(output, `projects/${projectId}/logo-${job.id}.${format}`, format === 'svg' ? 'image/svg+xml' : 'image/png');
  const marked = await markCreditTransaction({ transactionId: job.chargeId, status: 'succeeded', metadata: { logoOutput: { url: savedUrl, format } } });
  if (!marked) throw new Error('Could not finalize logo billing.');
  const project = await patchJob(userId, projectId, job.id, { status: 'succeeded', url: savedUrl, format }, ['saving', 'running']);
  return project;
}

async function readLogoStyleReference(userId, projectId, input) {
  if (!input.styleReferenceUrl) return null;
  if (input.operation !== 'generate' || input.mode !== 'text') throw new Error('Style inspiration is available for Text to Logo creation only.');
  if (!isOwnedStorageUrl(input.styleReferenceUrl, { userId, projectId })) throw new Error('Upload style inspiration to your own storage first.');
  const { buffer, response } = await fetchWithSSRFProtection(input.styleReferenceUrl, {
    allowedHosts: getAllowedStorageHosts(), maxBytes: 4 * 1024 * 1024, allowedContentTypes: ['image/'],
  });
  if (!response.ok) throw new Error('Style inspiration could not be loaded. Upload it again.');
  const metadata = await sharp(buffer, { limitInputPixels: 25_000_000 }).metadata();
  if (!['png', 'jpeg', 'webp'].includes(metadata.format)) throw new Error('Use a PNG, JPG or WebP style inspiration image.');
  return buffer;
}

export async function startLogoOperation(userId, project, input, prepared = false) {
  // Direct service callers must obey creation rules before any reservation or billing.
  // Refinement identity is resolved separately from the trusted saved source below.
  if ((input.operation || 'generate') === 'generate') input = validateLogoOperation(input);
  const projectId = project.id;
  project = (await accessibleLogoProject(userId, projectId, PROJECT_ACCESS.EDIT)).project;
  const vectorizerWorkspace = project.canvas_data.tool === VECTORIZER_WORKSPACE;
  if (vectorizerWorkspace && (input.operation !== 'vectorize' ||
      !project.canvas_data.jobs.some(job => job.operation === 'import' && job.id === input.sourceId))) {
    throw new Error('Select the uploaded artwork to vectorize.');
  }
  const previous = project.canvas_data.jobs.find(item => item.id === input.requestId);
  if (previous && !prepared) return project; // A replay can never submit or charge again.
  const styleReferenceBuffer = await readLogoStyleReference(userId, projectId, input);
  if (input.operation === 'variations' && !input.sourceId) throw new Error('Select a saved logo to create variations.');
  let sourceUrl = input.sourceUrl;
  let sourceBuffer;
  let sourceFormat;
  if (input.sourceId) {
    const source = project.canvas_data.jobs.find(item => item.id === input.sourceId && item.status === 'succeeded');
    if (!source) throw new Error('Select a saved logo as your source.');
    if (input.operation === 'vectorize' && source.format === 'svg') throw new Error('This logo is already a vector. Download SVG directly.');
    sourceFormat = source.format;
    sourceUrl = source.url;
    // Preserve creation mode through utility versions for history and variation
    // routing. AI Edit selects its editing provider independently below.
    if (input.operation !== 'generate') {
      const sourceContext = logoVariationSource(source, project.canvas_data.jobs);
      input = { ...input, mode: sourceContext.mode, style: sourceContext.style,
        ...(input.operation === 'edit' ? { style: sourceContext.style, brand: sourceContext.brand, tagline: sourceContext.tagline }
          : input.operation === 'variations' ? applyLogoVariationStyle(sourceContext, input.variationStyle) : {}) };
    }
  }
  if (sourceUrl) {
    if (!isOwnedStorageUrl(sourceUrl, { userId: vectorizerWorkspace ? project.user_id : userId, projectId })) throw new Error('Upload an image to your own storage first.');
    const { buffer, response } = await fetchWithSSRFProtection(sourceUrl, {
      allowedHosts: getAllowedStorageHosts(), maxBytes: sourceFormat === 'svg' ? DEFAULT_MAX_SVG_BYTES : DEFAULT_MAX_IMAGE_BYTES, allowedContentTypes: ['image/'],
    });
    if (!response.ok) throw new Error('Source image could not be loaded.');
    sourceBuffer = buffer;
    if (sourceFormat === 'svg') validateLogoSvg(buffer);
    const metadata = await sharp(buffer, { limitInputPixels: 25_000_000 }).metadata();
    if (!['png', 'jpeg', 'webp', ...(sourceFormat === 'svg' ? ['svg'] : [])].includes(metadata.format)) throw new Error('Use a PNG, JPG or WebP source image.');
    if (vectorizerWorkspace) {
      const { width, height } = metadata;
      if (!width || !height || Math.min(width, height) < 256 || Math.max(width, height) > 4096 || width * height > 16_000_000) {
        throw new Error('Choose an image with sides between 256 and 4096 px and up to 16 megapixels.');
      }
      sourceFormat = metadata.format;
    }
  }
  // Source-derived style selects the provider; client tab/style cannot reroute edits.
  const useNano = logoUsesNano(input);
  if (useNano) {
    if (!process.env.FAL_KEY) throw new Error(input.operation === 'edit' ? 'AI Edit is not configured on this server.' : 'Nano Banana logo generation is not configured on this server.');
  } else if (!(process.env.RECRAFT_API_TOKEN || process.env.RECRAFT_API_KEY)) {
    throw new Error(vectorizerWorkspace ? 'VELA Vectorizer Pro is temporarily unavailable.' : 'Recraft is not configured on this server.');
  }
  let claimed = false;
  const now = new Date().toISOString();
  project = await mutateLogoProject(userId, projectId, state => {
    claimed = false;
    if (prepared) {
      const reserved = state.jobs.find(item => item.id === input.requestId);
      if (!reserved || reserved.status !== 'starting' || reserved.submissionClaimed || reserved.billedUserId !== userId) return null;
      reserved.submissionClaimed = true;
      claimed = true;
      return state;
    }
    if (state.jobs.some(item => item.id === input.requestId)) return null;
    if (input.operation === 'vectorize' && input.sourceId && state.jobs.some(item => item.operation === 'vectorize' && item.sourceId === input.sourceId
      && (item.status === 'succeeded' || LOGO_ACTIVE.includes(item.status)))) throw new Error('An SVG already exists or is being created for this logo. Use Download when it is ready.');
    if (!logoBatchCapacity(state.jobs).remaining) throw new Error('Wait for your current logos to finish first.');
    const visualGuidance = useNano ? null : logoVisualDirection(input, process.env.LOGO_TEXT_VISUAL_STYLES);
    let reservedInput = visualGuidance ? { ...input, visualGuidance } : input;
    if (input.operation === 'generate' && input.mode === 'text' && input.generationOptions?.seed !== undefined) reservedInput = { ...reservedInput, seed: input.generationOptions.seed };
    if (input.operation === 'generate' && input.mode === 'text' && input.style === 'badge') {
      reservedInput = { ...reservedInput, compilerVersion: logoCompilerVersion('badge'), compiledPrompt: buildLogoPrompt(input) };
    }
    if (input.operation === 'edit') {
      const replacement = logoReplacementText(input.prompt);
      reservedInput = { ...input, editPromptVersion: 'logo-edit-2',
        editIntent: replacement ? { type: 'replace-main-text', sourceText: input.brand, targetText: replacement } : { type: 'visual' },
        ...(replacement ? { brand: replacement } : {}) };
      // Freeze only the edit contract, never the source's creation prompt or
      // style guides. Queued recovery uses this same signed request.
      reservedInput.compiledPrompt = buildLogoPrompt(reservedInput);
    }
    if (input.operation === 'variations') {
      const source = state.jobs.find(item => item.id === input.sourceId && item.status === 'succeeded');
      if (!source || source.url !== sourceUrl) throw new Error('Select a saved logo as your source.');
      const context = applyLogoVariationStyle(logoVariationSource(source, state.jobs), input.variationStyle);
      // Allocate inside the revision transaction so simultaneous options cannot
      // receive the same direction. Failed attempts also advance exploration.
      const index = state.jobs.filter(item => item.operation === 'variations' && item.sourceId === source.id).length;
      const variationPlan = planLogoVariation(context, index);
      reservedInput = { ...input, ...context, variationPlan,
        compiledPrompt: compileLogoVariation(context, variationPlan), seed: parseInt(input.requestId.slice(0, 8), 16) };
    }
    state.jobs.push({ ...reservedInput, billedUserId: userId, creditCost: logoOperationCost(input.operation, reservedInput.mode), id: input.requestId, sourceUrl, status: 'starting', createdAt: now, updatedAt: now });
    claimed = true;
    return state;
  });
  if (!claimed) return project;
  let job = project.canvas_data.jobs.find(item => item.id === input.requestId);
  try {
    const charge = await chargeCreditsVerified({ userId, projectId, feature: project.canvas_data.tool,
      action: vectorizerWorkspace ? 'VELA Vectorizer Pro' : `Logo Studio: ${input.operation}`, amount: job.creditCost,
      idempotencyKey: chargeKey(projectId, job.id), metadata: { jobId: job.id, operation: input.operation } });
    if (charge.replayed) {
      const original = await findCharge(projectId, job);
      const output = original?.transaction_status === 'succeeded' && original.metadata?.logoOutput;
      return patchJob(userId, projectId, job.id, output
        ? { status: 'succeeded', chargeId: charge.transactionId, url: output.url, format: output.format }
        : { status: 'failed', error: 'This request has already been submitted. Start a new operation.' }, ['starting']);
    }
    project = await patchJob(userId, projectId, job.id, { chargeId: charge.transactionId, isOwnerTest: charge.isOwnerTest }, ['starting']);
    job = project.canvas_data.jobs.find(item => item.id === job.id);
    if (useNano) {
      let image = sourceUrl;
      if (job.operation === 'generate' && job.mode === 'text') image = styleReferenceBuffer ? await prepareNanoLogoStyleReference(styleReferenceBuffer) : undefined;
      if (sourceFormat === 'svg') {
        const png = await sharp(sourceBuffer, { limitInputPixels: 25_000_000 }).resize({ width: 1024, height: 1024, fit: 'inside' }).png().toBuffer();
        image = `data:image/png;base64,${png.toString('base64')}`;
      }
      const plan = nanoLogoPlan(job, image);
      await patchJob(userId, projectId, job.id, { provider: 'fal', endpoint: plan.endpoint, model: plan.model, estimatedCostUsd: plan.cost,
        ...(styleReferenceBuffer ? { visualGuideResult: { role: 'user-style-inspiration', referenceCount: 1, match: job.generationOptions?.styleMatch || 'flexible' } } : {}),
      }, ['starting']);
      const result = await fal.queue.submit(plan.endpoint, { input: plan.input });
      if (!result.request_id) throw new Error('The image model did not accept this request.');
      return await patchJob(userId, projectId, job.id, { status: 'queued', providerRequestId: result.request_id }, ['starting']);
    }
    project = await patchJob(userId, projectId, job.id, { status: 'running', provider: 'recraft' }, ['starting']);
    job = project.canvas_data.jobs.find(item => item.id === job.id);
    const result = await generateRecraftLogo(job, sourceBuffer, sourceFormat, {
      styleReferenceBuffer, vectorizer: vectorizerWorkspace ? RECRAFT_VECTORIZER_PRO : undefined,
    });
    // Persist the remote output before saving so a refresh can finish a crashed save.
    project = await patchJob(userId, projectId, job.id, {
      status: 'saving', endpoint: result.endpoint, model: result.model, providerRequestId: result.providerRequestId,
      providerOutputUrl: result.url, outputFormat: result.format, estimatedCostUsd: result.cost,
      ...(result.visualGuideResult ? { visualGuideResult: result.visualGuideResult } : {}),
    }, ['running']);
    job = project.canvas_data.jobs.find(item => item.id === job.id);
    await recordProviderUsage({ userId, projectId, creditTransactionId: job.chargeId, provider: 'recraft', endpoint: result.endpoint,
      providerRequestId: result.providerRequestId, estimatedCostUsd: result.cost, isOwnerTest: job.isOwnerTest,
      ...(result.visualGuideResult ? { metadata: { visualGuidance: result.visualGuideResult } } : {}),
    });
    return await saveOutput(userId, projectId, job, result.url, result.format);
  } catch (error) {
    const message = error.code === 'INSUFFICIENT_CREDITS' ? 'Not enough credits for this operation.'
      : error.code === 'PROFILE_NOT_FOUND' ? 'Your account is not ready for billing. Please sign in again.'
      : 'This operation could not be completed. Please try again.';
    if (useNano && error.status) {
      const { message: providerMessage, ...details } = logoFalFailure(error, message);
      console.error('[Logo Studio] Provider submission failed:', details);
      return failJob(userId, projectId, job, providerMessage, { ...details, failureStage: 'provider-submit' });
    }
    console.error('[Logo Studio] Operation failed:', error.message);
    return failJob(userId, projectId, job, message);
  }
}

// One durable reservation and one planner call per text-generation batch.
// Replay/status reads never initiate paid work; stale reservations use normal timeout recovery.
export async function startLogoTextBatch(userId, project, input, count) {
  if ((input.operation || 'generate') === 'generate') input = validateLogoOperation(input);
  if (input.operation !== 'generate' || input.mode !== 'text' || input.sourceId || input.sourceUrl
    || !Number.isInteger(count) || count < 1 || count > LOGO_BATCH_LIMIT) throw new Error('Choose one to four Text to Logo options.');
  if (logoUsesNano(input)) {
    if (!process.env.FAL_KEY) throw new Error('Nano Banana logo generation is not configured on this server.');
  } else if (!(process.env.RECRAFT_API_TOKEN || process.env.RECRAFT_API_KEY)) throw new Error('Recraft is not configured on this server.');
  const id = project.id;
  project = (await accessibleLogoProject(userId, id, PROJECT_ACCESS.EDIT)).project;
  if (project.canvas_data.tool === VECTORIZER_WORKSPACE) throw new Error('This workspace only vectorizes uploaded artwork.');
  if (project.canvas_data.batches?.some(batch => batch.id === input.requestId)) return project;
  // Validate the optional reference before reserving or billing any batch slot.
  await readLogoStyleReference(userId, id, input);
  const { data: profile, error: profileError } = await adminSupabase.from('profiles').select('credits').eq('id', userId).maybeSingle();
  if (profileError || !profile) throw new Error('Your account is not ready for billing. Please sign in again.');
  if (Number(profile.credits) < count * logoOperationCost('generate', 'text')) throw new Error('Not enough credits for these logo options.');
  const ids = Array.from({ length: count }, () => randomUUID());
  const visualGuidance = logoUsesNano(input) ? null : logoVisualDirection(input, process.env.LOGO_TEXT_VISUAL_STYLES);
  let claimed = false;
  project = await mutateLogoProject(userId, id, state => {
    claimed = false;
    if (state.batches?.some(batch => batch.id === input.requestId)) return null;
    if (state.jobs.some(job => LOGO_ACTIVE.includes(job.status))) throw new Error('Wait for your current logos to finish first.');
    const now = new Date().toISOString();
    state.batches = [...(state.batches || []), { id: input.requestId, jobIds: ids, createdAt: now, billedUserId: userId }];
    for (const [index, jobId] of ids.entries()) state.jobs.push({ ...input, ...(visualGuidance ? { visualGuidance } : {}),
      ...(input.style === 'badge' ? { compilerVersion: logoCompilerVersion('badge'), compiledPrompt: buildLogoPrompt(input) } : {}),
      id: jobId, requestId: jobId, batchId: input.requestId,
      seed: input.generationOptions?.seed === undefined ? parseInt(jobId.slice(0, 8), 16) : (input.generationOptions.seed + index) % 4294967296,
      billedUserId: userId, creditCost: logoOperationCost('generate', 'text'), status: 'starting', createdAt: now, updatedAt: now });
    claimed = true;
    return state;
  });
  if (!claimed) return project;
  try {
    // The non-Streetwear planner is bounded, local and free. Every batch needs
    // distinct construction assignments, including deployments without the old
    // experimental planner flag. Keep the established Streetwear flow intact.
    if (input.style !== 'streetwear-lettering' || input.generationOptions?.conceptMode === 'faithful' || process.env.LOGO_ART_DIRECTION_ENABLED === 'true') {
      const plan = await planLogoDirections(input, count);
      const logged = await recordProviderUsage({ projectId: id, userId, provider: plan.metadata.provider || 'local',
        endpoint: plan.metadata.endpoint || 'logo-art-direction', providerRequestId: input.requestId,
        estimatedCostUsd: Number.isFinite(plan.metadata.usage?.cost) && plan.metadata.usage.cost >= 0 ? plan.metadata.usage.cost : null,
        metadata: { ...plan.metadata, batchId: input.requestId, imageCalls: 0 } });
      project = await mutateLogoProject(userId, id, state => {
        const batch = state.batches.find(b => b.id === input.requestId);
        batch.planner = { ...plan.metadata, usageRecorded: logged }; batch.compilerVersion = logoCompilerVersion(input.style);
        ids.forEach((jobId, i) => {
          const job = state.jobs.find(j => j.id === jobId);
          if (job.status !== 'starting' || job.submissionClaimed) return;
          job.artDirection = plan.directions[i]; job.designBrief = plan.brief;
          job.compilerVersion = logoCompilerVersion(input.style);
          job.compiledPrompt = compileLogoDirection(plan.brief, plan.directions[i]);
        });
        return state;
      });
    }
    // Nano styles queue asynchronously; Recraft styles return synchronously.
    // Each reserved output keeps an independent claim, provider and charge.
    const results = await Promise.allSettled(ids.map(jobId => startLogoOperation(userId, project, { ...input, requestId: jobId }, true)));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    return (await accessibleLogoProject(userId, id, PROJECT_ACCESS.EDIT)).project;
  } catch (error) {
    for (const jobId of ids) {
      const job = project.canvas_data.jobs.find(j => j.id === jobId);
      if (job?.status === 'starting' && !job.submissionClaimed) project = await failJob(userId, id, job, 'Logo preparation could not be completed.');
    }
    throw error;
  }
}

export async function refreshLogoJob(userId, project, id) {
  let job = project.canvas_data.jobs.find(item => item.id === id);
  if (!job || !LOGO_ACTIVE.includes(job.status)) return project;
  if (job.status === 'refunding') return failJob(userId, project.id, job, job.error || 'The operation could not be completed.');
  if (job.provider === 'recraft') {
    if (!job.providerOutputUrl) return logoJobTimedOut(job) ? failJob(userId, project.id, job, 'The operation timed out.') : project;
    if (job.status === 'saving' && Date.now() - Date.parse(job.updatedAt) < 90_000) return project;
    let claimed = false;
    project = await mutateLogoProject(userId, project.id, state => {
      claimed = false;
      const current = state.jobs.find(item => item.id === id);
      if (!current || !LOGO_ACTIVE.includes(current.status) || current.status === 'refunding'
        || (current.status === 'saving' && Date.now() - Date.parse(current.updatedAt) < 90_000)) return null;
      current.status = 'saving'; current.updatedAt = new Date().toISOString(); claimed = true; return state;
    });
    if (!claimed) return project;
    job = project.canvas_data.jobs.find(item => item.id === id);
    try { return await saveOutput(userId, project.id, job, job.providerOutputUrl, job.outputFormat); }
    catch { return failJob(userId, project.id, job, 'The logo could not be saved.'); }
  }
  // Nano Text, Image/Sketch, AI edits and legacy fal jobs share queue recovery.
  if (!job.providerRequestId || !['queued', 'running', 'saving'].includes(job.status)) {
    return logoJobTimedOut(job) ? failJob(userId, project.id, job, 'The operation timed out.') : project;
  }
  // A short save lease prevents duplicate uploads from concurrent polling tabs.
  if (job.status === 'saving' && Date.now() - Date.parse(job.updatedAt) < 90_000) return project;
  let status;
  try { status = await fal.queue.status(job.endpoint, { requestId: job.providerRequestId, logs: false }); }
  catch (error) {
    if ([400, 404, 422].includes(error.status)) {
      const { message, ...details } = logoFalFailure(error, 'The provider could not complete this logo.');
      return failJob(userId, project.id, job, message, { ...details, failureStage: 'provider-status' });
    }
    if (logoJobTimedOut(job)) return failJob(userId, project.id, job, 'The operation could not be recovered.');
    return project; // A temporary status outage must not refund an active job.
  }
  if (status.status !== 'COMPLETED') {
    if (logoJobTimedOut(job)) return failJob(userId, project.id, job, 'The operation timed out.');
    if (status.status === 'IN_PROGRESS' && job.status === 'queued') return patchJob(userId, project.id, id, { status: 'running' }, ['queued']);
    return project;
  }
  let claimed = false;
  project = await mutateLogoProject(userId, project.id, state => {
    claimed = false;
    const current = state.jobs.find(item => item.id === id);
    if (!['queued', 'running', 'saving'].includes(current.status) || (current.status === 'saving' && Date.now() - Date.parse(current.updatedAt) < 90_000)) return null;
    current.status = 'saving'; current.updatedAt = new Date().toISOString(); claimed = true;
    return state;
  });
  if (!claimed) return project;
  job = project.canvas_data.jobs.find(item => item.id === id);
  let failureStage = 'provider-result';
  try {
    const result = await fal.queue.result(job.endpoint, { requestId: job.providerRequestId });
    const url = result.data?.images?.[0]?.url || result.data?.image?.url;
    if (!url) throw new Error('Provider returned no image.');
    await recordProviderUsage({ userId: job.billedUserId || project.user_id, projectId: project.id, creditTransactionId: job.chargeId, provider: 'fal', endpoint: job.endpoint, providerRequestId: job.providerRequestId,
      estimatedCostUsd: job.estimatedCostUsd ?? (job.endpoint?.startsWith('fal-ai/nano-banana-pro') ? 0.15
        : job.endpoint?.startsWith('fal-ai/nano-banana-2') ? 0.08 : null), isOwnerTest: job.isOwnerTest });
    failureStage = 'storage';
    return await saveOutput(userId, project.id, job, url, 'png');
  } catch (error) {
    const { message, ...details } = logoFalFailure(error, failureStage === 'provider-result'
      ? 'The image provider could not return this logo. Please try again.' : 'The logo could not be saved.');
    console.error('[Logo Studio] Logo failed:', { failureStage, ...details, errorName: error.name });
    return failJob(userId, project.id, job, message, { failureStage, ...details });
  }
}
