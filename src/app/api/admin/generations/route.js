import { adminSupabase } from '@/lib/supabase';
import { authenticateGalleryRequest } from '@/lib/adminGalleryAuth';
import { PROJECT_RETENTION_MS } from '@/lib/projectAccess';
import { jobStore } from '@/lib/objectLayers/workspaceStore';
import {
  HISTORY_FIELDS, HISTORY_PAGE_SIZE, SEPARATE_ART_HISTORY_TOOL, parseHistoryParams, historyCursor, historyExpiry,
  historyPage, historySummary, outputImage, separateArtHistoryQuery, hasSeparateArtResult, separateArtHistorySummary, newestHistoryFirst,
} from '@/lib/adminGenerationHistory.mjs';

export const runtime = 'nodejs';
const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' } });
const missing = () => json({ error: 'Result not found or expired.' }, 404);

async function details(filters, now, cutoff) {
  if (filters.tool === SEPARATE_ART_HISTORY_TOOL) {
    const { data: entry, error } = await separateArtHistoryQuery(adminSupabase, cutoff).eq('id', filters.id).maybeSingle();
    if (error) throw error;
    if (!hasSeparateArtResult(entry, now, PROJECT_RETENTION_MS)) return missing();
    const summary = separateArtHistorySummary(entry, PROJECT_RETENTION_MS);
    const job = await jobStore(summary.projectId).get(summary.projectId, entry.version_id);
    if (job.state !== 'ready' || Date.parse(summary.expiresAt) <= Date.now()) return missing();
    const { data: account } = await adminSupabase.auth.admin.getUserById(summary.userId).catch(() => ({}));
    return json({ project: {
      ...summary,
      email: account?.user?.email || null,
      layers: job.objects.map(({ id, name }) => ({ id, name: String(name || 'Layer').slice(0, 100) })),
      activity: [{ provider: 'fal', model: String(entry.model || job.model || '').slice(0, 160), status: 'succeeded', createdAt: summary.createdAt }],
    } });
  }

  const { data: project, error } = await adminSupabase.from('projects').select(HISTORY_FIELDS).eq('id', filters.id).gt('created_at', cutoff).maybeSingle();
  if (error) throw error;
  if (!project || historyExpiry(project, PROJECT_RETENTION_MS) <= now || !outputImage(project)) return missing();
  const [account, usage] = await Promise.allSettled([
    adminSupabase.auth.admin.getUserById(project.user_id),
    adminSupabase.from('provider_usage_logs').select('provider,endpoint,estimated_cost_usd,request_status,metadata,created_at').eq('project_id', project.id).order('created_at', { ascending: false }).limit(8),
  ]);
  const email = account.status === 'fulfilled' ? account.value.data?.user?.email || null : null;
  const activity = usage.status === 'fulfilled' && !usage.value.error ? (usage.value.data || []).map(row => ({
    provider: row.provider, model: String(row.metadata?.model || row.endpoint || '').slice(0, 160),
    costUsd: row.estimated_cost_usd == null ? null : Number(row.estimated_cost_usd),
    status: row.request_status, createdAt: row.created_at,
  })) : [];
  return json({ project: { ...historySummary(project, PROJECT_RETENTION_MS), email, activity } });
}

export async function GET(request) {
  try {
    const auth = await authenticateGalleryRequest(request);
    if (!auth.user) return json({ error: auth.error }, auth.status);
    let filters;
    try { filters = parseHistoryParams(new URL(request.url).searchParams); }
    catch (error) { return json({ error: error.message }, 400); }
    const now = Date.now();
    const cutoff = new Date(now - PROJECT_RETENTION_MS).toISOString();
    if (filters.id) return await details(filters, now, cutoff);

    let flatResults = null;
    if (filters.tool !== SEPARATE_ART_HISTORY_TOOL) {
      flatResults = adminSupabase.from('projects').select(HISTORY_FIELDS)
        .gt('created_at', cutoff).or('generated_image_url.not.is.null,upscaled_image_url.not.is.null');
      if (filters.tool) flatResults = flatResults.eq('trace_type', filters.tool);
    }
    const separateResults = !filters.tool || filters.tool === SEPARATE_ART_HISTORY_TOOL
      ? separateArtHistoryQuery(adminSupabase, cutoff) : null;
    const [flat, separate] = await Promise.all([
      flatResults ? historyPage(flatResults, filters) : {},
      separateResults ? historyPage(separateResults, filters) : {},
    ]);
    if (flat.error || separate.error) throw flat.error || separate.error;

    const rows = [...(flat.data || []), ...(separate.data || [])].sort(newestHistoryFirst);
    const page = rows.slice(0, HISTORY_PAGE_SIZE);
    const projects = page.flatMap(row => {
      if (Object.hasOwn(row, 'project')) return hasSeparateArtResult(row, now, PROJECT_RETENTION_MS)
        ? [separateArtHistorySummary(row, PROJECT_RETENTION_MS)] : [];
      return outputImage(row) && historyExpiry(row, PROJECT_RETENTION_MS) > now
        ? [historySummary(row, PROJECT_RETENTION_MS)] : [];
    });
    return json({
      projects,
      nextCursor: rows.length > HISTORY_PAGE_SIZE ? historyCursor(page.at(-1)) : null,
      retentionDays: PROJECT_RETENTION_MS / 86_400_000,
    });
  } catch (error) {
    if (error.status === 404) return missing();
    console.error('[Admin history] Read failed:', error.code || error.name || 'Error');
    return json({ error: 'Unable to load generation history. Please retry.' }, 503);
  }
}
