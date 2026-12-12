import { NextResponse } from 'next/server';
import { adminSupabase } from '@/lib/supabase';
import { authenticateRequest, PROJECT_ACCESS } from '@/lib/projectAccess';
import { enforceRateLimit } from '@/lib/rateLimit';
import { LOGO_ACTIVE, publicLogoProject, validateLogoOperation, UUID } from '@/lib/logoStudio.mjs';
import { releaseFinishedLogo } from '@/lib/logoLimit';
import { accessibleLogoProject, createLogoState, startLogoOperation, startLogoTextBatch, refreshLogoJob } from '@/lib/logoStudioServer';
import { isOwnedStorageUrl } from '@/lib/ssrf';
import { VECTORIZER_WORKSPACE } from '@/lib/recraftVectorizer.mjs';

export const runtime = 'nodejs';
export const maxDuration = 180;

export async function GET(request) {
  const { user } = await authenticateRequest(request);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const limit = await enforceRateLimit({ namespace: 'logo-status', recover: true, identifier: user.id, max: 100, window: '60 s', windowMs: 60_000 });
  if (!limit.success) return limit.response;
  const { searchParams } = new URL(request.url);
  try {
    const id = searchParams.get('id');
    if (!id) {
      const { data, error } = await adminSupabase.from('projects').select('id,name,created_at')
        .eq('user_id', user.id).eq('canvas_data->>tool', 'logo_studio')
        .gte('created_at', new Date(Date.now() - 3 * 86400_000).toISOString()).order('created_at', { ascending: false }).limit(50);
      if (error) throw new Error('Could not load logo projects.');
      return NextResponse.json({ projects: data }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (!UUID.test(id)) return NextResponse.json({ error: 'Invalid project ID.' }, { status: 400 });
    const authorized = await accessibleLogoProject(user.id, id);
    let project = authorized.project;
    // Reading a saved job may finish its existing output, never start a paid operation.
    if (searchParams.get('job')) {
      const jobId = searchParams.get('job');
      project = await refreshLogoJob(project.user_id, project, jobId);
      await releaseFinishedLogo(project, jobId);
    }
    return NextResponse.json({ project: publicLogoProject(project, authorized.access) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
}

export async function POST(request) {
  let admission;
  const { user } = await authenticateRequest(request);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const limit = await enforceRateLimit({ namespace: 'logo-create', identifier: user.id, max: 12, window: '60 s', windowMs: 60_000 });
  if (!limit.success) return limit.response;
  try {
    if (Number(request.headers.get('content-length') || 0) > 16_384) return NextResponse.json({ error: 'Request too large.' }, { status: 413 });
    const body = await request.json();
    if (JSON.stringify(body).length > 16_384) return NextResponse.json({ error: 'Request too large.' }, { status: 413 });
    if (body.action === 'create' || body.action === 'create-vectorizer') {
      const isVectorizer = body.action === 'create-vectorizer';
      const fallbackName = isVectorizer ? 'Untitled artwork' : 'Untitled logo';
      const name = String(body.name || fallbackName).replace(/<[^>]*>/g, '').trim().slice(0, 100) || fallbackName;
      const id = crypto.randomUUID();
      const sourceUrl = isVectorizer ? body.sourceUrl : null;
      if (isVectorizer && (typeof sourceUrl !== 'string' || !isOwnedStorageUrl(sourceUrl, { userId: user.id }))) {
        throw new Error('Upload an image to your own storage first.');
      }
      const jobs = isVectorizer ? [{
        id: crypto.randomUUID(), operation: 'import', status: 'succeeded', mode: 'image',
        style: 'minimalist', url: sourceUrl, createdAt: new Date().toISOString(),
      }] : [];
      const { data, error } = await adminSupabase.from('projects').insert({ id, user_id: user.id, name,
        trace_type: 'logo', original_image_url: sourceUrl,
        canvas_data: createLogoState(user.id, id, jobs, isVectorizer ? VECTORIZER_WORKSPACE : undefined) }).select('*').single();
      if (error) throw new Error(isVectorizer ? 'Could not create your vectorizer project.' : 'Could not create your logo project.');
      return NextResponse.json({ project: publicLogoProject(data) });
    }
    if (!UUID.test(body.projectId || '')) throw new Error('Invalid project ID.');
    const input = validateLogoOperation(body);
    const { project, access } = await accessibleLogoProject(user.id, body.projectId, PROJECT_ACCESS.EDIT);
    const work = project.id + ':' + input.requestId;
    const state = project.canvas_data;
    const replay = state.jobs?.some(job => job.id === input.requestId) || state.batches?.some(batch => batch.id === input.requestId);
    if (replay) return NextResponse.json({ project: publicLogoProject(project, access) });
    admission = await enforceRateLimit({ feature: input.operation === 'vectorize' ? 'vector' : 'logo', existingGuard: true, identifier: user.id, work });
    if (!admission.success) return admission.response;
    const updated = body.action === 'generate-text-batch'
      ? await startLogoTextBatch(user.id, project, input, body.count)
      : await startLogoOperation(user.id, project, input);
    if (updated.canvas_data?.jobs?.some(job => (job.batchId || job.id) === input.requestId &&
        LOGO_ACTIVE.includes(job.status))) admission = null;
    return NextResponse.json({ project: publicLogoProject(updated, access) });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  } finally { await admission?.finish?.(); }
}
