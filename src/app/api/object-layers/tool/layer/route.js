import { after } from 'next/server';
import { objectProject, errorResponse } from '@/lib/objectLayers/request';
import { jobStore } from '@/lib/objectLayers/workspaceStore';
import { isLayerHidden, layerError } from '@/lib/objectLayers/review.mjs';
import { prepareLayerToolResult, selectedLayerImage, visibleLayerInkBounds } from '@/lib/objectLayers/layerToolImage.mjs';
import { runLayerToolProvider } from '@/lib/objectLayers/layerToolProvider';
import { chargeCreditsVerified, markCreditTransaction, recordProviderUsage, refundCreditVerified } from '@/lib/creditLedger';
import { CREDIT_COST } from '@/lib/pricing';
import { enforceRateLimit } from '@/lib/rateLimit';
import { responseToLimitedBuffer } from '@/lib/ssrf';

export const runtime = 'nodejs';
export const maxDuration = 300;

const tools = {
  vectorize: { label: 'Vectorized', cost: CREDIT_COST.logoVectorize },
  background: { label: 'Background removed', cost: CREDIT_COST.removeBg },
  upscale: { label: 'Upscaled', cost: CREDIT_COST.upscale },
  edit: { label: 'AI edit', cost: CREDIT_COST.artworkEdit },
};
const noStore = { 'Cache-Control': 'private, no-store' };
const unsignedInteger = value => /^\d+$/.test(value ?? '') && Number.isSafeInteger(Number(value));
const operationKey = (actor, operation) => {
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(operation ?? ''))
    throw layerError('Choose a valid layer action.', 400);
  return actor + ':' + operation.toLowerCase();
};

async function refund(transactionId, operation) {
  const result = await refundCreditVerified({ chargeTransactionId: transactionId, reason: 'Layer action failed',
    action: 'Layer action refund', metadata: { operation } });
  if (!result.refunded) throw new Error('Layer action refund is pending');
}

async function processLayer({ store, job, project, user, operation, key, row, prompt }) {
  let charge, receipt;
  const tool = tools[key];
  try {
    const source = await selectedLayerImage(store, project.id, job, row);
    charge = await chargeCreditsVerified({ userId: user.id, projectId: project.id,
      feature: 'layer_' + key, action: 'Separate Art ' + tool.label, amount: tool.cost,
      idempotencyKey: 'separate-art-layer:' + operation, metadata: { job: job.id, layer: row.ids[0], tool: key } });
    await store.setLayerToolCharge(operation, charge.transactionId);
    if (charge.replayed) throw new Error('This layer action was already submitted');
    const result = await runLayerToolProvider(key, source.image, prompt);
    receipt = result.receipt;
    const part = await prepareLayerToolResult(key, source, result.buffer);
    const inkById = await visibleLayerInkBounds(store, project.id, await store.get(project.id, job.id));
    await store.finishLayerTool(project.id, job.id, operation, row, tool.label, part, inkById);
  } catch (error) {
    let message = error.code === 'INSUFFICIENT_CREDITS'
      ? 'This action needs ' + tool.cost + ' credits.'
      : error.status >= 400 && error.status < 500 ? error.message : 'Could not create the layer copy. Please try again.';
    let refundPending = false;
    if (charge) {
      try {
        await refund(charge.transactionId, operation);
        message += ' Credits refunded.';
      } catch {
        refundPending = true;
        console.error('[Separate Art layer] Could not refund layer action', operation);
      }
    }
    await store.failLayerTool(operation, message, refundPending);
    console.warn('[Separate Art layer]', key, error.code || error.name, error.status || '');
    if (!receipt) return;
  }
  const state = await store.layerToolStatus(project.id, job.id, user.id, operation);
  if (state?.status === 'succeeded') await markCreditTransaction({ transactionId: charge.transactionId, status: 'succeeded' });
  if (receipt) await recordProviderUsage({ ...receipt, creditTransactionId: charge.transactionId, projectId: project.id,
    userId: user.id, isOwnerTest: charge.isOwnerTest, metadata: { job: job.id, layer: row.ids[0], tool: key } });
}

export async function GET(request) {
  try {
    const { project, params, user } = await objectProject(request);
    const store = jobStore(project.id), id = params.get('job');
    if (params.has('svg')) {
      const part = params.get('svg');
      if (!unsignedInteger(part)) throw layerError('Choose a valid layer.', 400);
      return new Response(await store.layerVector(project.id, id, Number(part)), { headers: {
        ...noStore, 'Content-Type': 'image/svg+xml', 'Content-Disposition': 'attachment; filename="layer-' + part + '.svg"',
        'Content-Security-Policy': "default-src 'none'; sandbox", 'X-Content-Type-Options': 'nosniff',
      } });
    }
    const operation = operationKey(user.id, params.get('operation'));
    const action = await store.layerToolStatus(project.id, id, user.id, operation);
    if (!action) throw layerError('This layer action has not been started.', 404);
    const interrupted = action.status === 'running' && action.started < Date.now() - 360_000;
    if (interrupted || action.status === 'refund_pending') {
      let message = action.error || 'The layer action was interrupted.';
      if (action.transaction_id) {
        try { await refund(action.transaction_id, operation); }
        catch { return Response.json({ state: 'refund_pending' }, { headers: noStore }); }
        message += ' Credits refunded.';
      }
      await store.failLayerTool(operation, message);
      return Response.json({ state: 'failed', error: message }, { headers: noStore });
    }
    return Response.json({ state: action.status, result: action.result, error: action.error,
      ...(action.status === 'succeeded' ? { job: await store.get(project.id, id) } : {}) }, { headers: noStore });
  } catch (error) { return errorResponse(error); }
}

export async function POST(request) {
  try {
    const { project, params, user } = await objectProject(request);
    const id = params.get('job'), key = params.get('tool'), target = params.get('target'), revision = params.get('revision');
    if (!Object.hasOwn(tools, key) || !unsignedInteger(target) || !unsignedInteger(revision))
      throw layerError('Choose a valid layer and action.', 400);
    const operation = operationKey(user.id, params.get('operation'));
    const store = jobStore(project.id);
    const accepted = () => Response.json({ state: 'accepted' }, { status: 202, headers: noStore });
    if (await store.layerToolStatus(project.id, id, user.id, operation)) return accepted();
    let prompt = '';
    if (key === 'edit') {
      if (Number(request.headers.get('content-length')) > 4096) throw layerError('The layer edit prompt is too long.', 413);
      try { prompt = (await responseToLimitedBuffer(request, 4096)).toString('utf8').trim(); }
      catch { throw layerError('The layer edit prompt is too long.', 413); }
      if (!prompt || prompt.length > 1000) throw layerError('Describe the layer edit in 1–1000 characters.', 400);
    }
    const limit = await enforceRateLimit({ namespace: 'separate-art-layer-actions', identifier: user.id, max: 20, window: '5 m', windowMs: 300000 });
    if (!limit.success) return limit.response;
    const current = await store.get(project.id, id);
    const row = current.review.find(item => item.ids[0] === Number(target));
    if (!row || isLayerHidden(row, current.review[0]?.designGroupHidden))
      throw layerError('Select a visible artwork layer.', 409);
    const admission = await enforceRateLimit({ feature: 'layer', identifier: user.id, work: operation });
    if (!admission.success) return admission.response;
    let scheduled = false;
    try {
      const { claimed, job } = await store.claimLayerTool(project.id, id, user.id, operation, Number(revision));
      if (claimed) {
        after(async () => {
          try { await processLayer({ store, job, project, user, operation, key, row, prompt }); }
          finally { await admission.finish?.(); }
        });
        scheduled = true;
      }
    } finally { if (!scheduled) await admission.finish?.(); }
    return accepted();
  } catch (error) { return errorResponse(error); }
}
