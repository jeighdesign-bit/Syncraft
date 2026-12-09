import { after } from 'next/server';
import { adminSupabase } from '@/lib/supabase';
import { extractionResolution } from '@/lib/extractionResolution.mjs';
import { isLocalOpenAiRequest, readLocalOpenAiKey, localOpenAiModel } from '@/lib/localOpenAiExtraction.mjs';
import { adobePluginsEnabled, ADOBE_INPUT_MODES, ADOBE_VECTOR_COLORS, UUID } from '@/lib/adobe/config.mjs';
import { authenticateDesktop, failure, pluginLimit } from '@/lib/adobe/session';
import { callHandler } from '@/lib/adobe/handlers';
import { createUpload, desktopHome, desktopProject, flatRevision, revision, summary, updateReference } from '@/lib/adobe/projects';
import { finishOperation, latestOperation, operationActions, reserveOperation } from '@/lib/adobe/operations';

export const runtime = 'nodejs';
export const maxDuration = 300;

async function access(request) {
  if (!adobePluginsEnabled() || !adminSupabase) return { response: failure(503, 'Syncraft for Adobe is unavailable.') };
  return authenticateDesktop(request, 'workspace');
}

async function velaAvailable(request) {
  if (!isLocalOpenAiRequest(request)) return false;
  try { localOpenAiModel(); return Boolean(await readLocalOpenAiKey()); }
  catch { return false; }
}

export async function GET(request) {
  try {
    const { user, response } = await access(request);
    if (response) return response;
    const id = new URL(request.url).searchParams.get('id');
    if (!id) return desktopHome(user, await velaAvailable(request));
    if (!UUID.test(id)) return failure(400, 'Invalid project.');
    const result = await desktopProject(user, id);
    if (!result) return failure(404, 'Project unavailable.');
    const operation = result.access === 'view' ? null : await latestOperation(user, id);
    return Response.json({ project: summary(result.project, result.access), operation });
  } catch (error) {
    console.error('[Adobe workspace read]', error?.code || error?.name);
    return failure(503, 'Could not load the workspace.');
  }
}

async function startOperation(request, user, project, body) {
  const { action, requestId } = body;
  if (!UUID.test(requestId || '')) return failure(400, 'Invalid operation.');
  const existing = await latestOperation(user, project.id, requestId);
  if (existing) return existing.action === action ? Response.json({ operation: existing }) : failure(409, 'That operation ID has already been used.');
  if (body.revision !== revision(project)) return failure(409, 'The artwork changed. Refresh the project and try again.');
  const input = { projectId: project.id };
  if (action === 'extract') {
    try { input.resolution = extractionResolution(body.resolution); }
    catch (error) { return failure(400, error.message); }
    input.step = 1;
    if (body.provider === 'vela') {
      if (!await velaAvailable(request)) return failure(409, 'Syncraft Vela is unavailable.');
      input.garmentProvider = 'openai';
    }
  } else if (action === 'vector') {
    if (!ADOBE_VECTOR_COLORS.includes(body.colors)) return failure(400, 'Choose a vector color setting.');
    input.colors = body.colors;
  } else if (action === 'extend') {
    input.pads = body.pads;
  } else {
    input.keepOriginal = false;
  }
  const lock = await reserveOperation(user, project, body);
  if (lock.response) return lock.response;
  if (lock.start) after(() => finishOperation(user, requestId, async () => {
    const latest = await desktopProject(user, project.id, 'edit');
    if (!latest || revision(latest.project) !== body.revision) return failure(409, 'The artwork changed before processing started.');
    return callHandler(request, user, action, input, 'adobe:' + action + ':' + user.id + ':' + requestId);
  }));
  return Response.json({ operation: lock.operation }, { status: 202 });
}

export async function POST(request) {
  try {
    const { user, response } = await access(request);
    if (response) return response;
    const body = await request.json().catch(() => null);
    if (!body || typeof body.action !== 'string') return failure(400, 'Invalid workspace request.');
    const { action, projectId } = body;
    if (action === 'upload' || action === 'create') {
      const limit = await pluginLimit(request, action, 20, user.id);
      if (!limit.success) return limit.response;
      if (action === 'upload') return createUpload(user, body);
      if (!ADOBE_INPUT_MODES.includes(body.mode) || typeof body.imageUrl !== 'string') return failure(400, 'Choose an extraction mode and reference.');
      return callHandler(request, user, 'create', { traceType: body.mode, imageUrl: body.imageUrl, projectName: body.name });
    }
    if (!UUID.test(projectId || '')) return failure(400, 'Invalid project.');
    const result = await desktopProject(user, projectId, 'edit');
    if (!result) return failure(403, 'This action requires project edit access.');
    const { project } = result;
    if (operationActions.includes(action)) return startOperation(request, user, project, body);
    if (action === 'edit-status') return callHandler(request, user, action, { projectId });
    if (action === 'upscale') {
      if (!['start', 'status', 'save'].includes(body.stageAction)) return failure(400, 'Invalid upscale action.');
      if (body.flatRevision !== flatRevision(project)) return failure(409, 'The flat artwork changed. Refresh the project.');
      return callHandler(request, user, action, { projectId, action: body.stageAction });
    }
    if (body.revision !== revision(project)) return failure(409, 'The artwork changed. Refresh the project and try again.');
    if (action === 'source-edit') {
      const limit = await pluginLimit(request, action, 12, user.id);
      return limit.success ? updateReference(user, project, body) : limit.response;
    }
    if (action === 'edit-preview') {
      return callHandler(request, user, action, { projectId, requestId: body.requestId, prompt: body.prompt,
        comments: body.comments, previewId: body.previewId, sourceUrl: project.generated_image_url });
    }
    if (action === 'edit-change') {
      return callHandler(request, user, action, { projectId, action: body.change, editId: body.editId,
        sourceUrl: project.generated_image_url });
    }
    return failure(400, 'Unknown workspace action.');
  } catch (error) {
    console.error('[Adobe workspace update]', error?.code || error?.name);
    return failure(503, 'The workspace did not respond. Reopen the project to check its status.');
  }
}
