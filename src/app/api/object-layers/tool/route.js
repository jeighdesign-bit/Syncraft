import { createHash, randomUUID } from 'node:crypto';
import { adminSupabase } from '@/lib/supabase';
import { uploadToR2 } from '@/lib/cloudflare';
import { enforceRateLimit } from '@/lib/rateLimit';
import { createLogoState } from '@/lib/logoStudioServer';
import { objectProject, errorResponse } from '@/lib/objectLayers/request';
import { jobStore } from '@/lib/objectLayers/workspaceStore';
import { BACKGROUND_DESIGN, layerError } from '@/lib/objectLayers/review.mjs';
import { layerOutputDocument, renderToolSource } from '@/lib/objectLayers/photoshop.mjs';
import { sheetOutputScale } from '@/lib/objectLayers/sheetOutput.mjs';

export const runtime = 'nodejs';
export const maxDuration = 120;

const tools = {
  vectorize: { type: 'logo', label: 'Vectorizer', path: '/logo-studio/' },
  upscale: { type: 'upscale', label: 'Upscale', path: '/workspace/' },
  background: { type: 'bg_remover', label: 'Background Remover', path: '/bg-remover/' },
  edit: { type: 'logo', label: 'AI Edit', path: '/workspace/' },
};

export async function POST(request) {
  try {
    const { project, user, params } = await objectProject(request);
    const key = params.get('tool'), target = params.get('target') || 'composition';
    if (!Object.hasOwn(tools, key)) throw layerError('Unknown artwork tool.', 400);
    const store = jobStore(project.id), job = await store.get(project.id, params.get('job'));
    if (job.state !== 'ready' || job.revision !== Number(params.get('revision'))) throw layerError('The artwork changed. Reopen the tool to use the latest edits.', 409);
    const row = job.review.find(row => String(row.ids[0]) === target);
    if (!row && target !== 'composition' && target !== BACKGROUND_DESIGN) throw layerError('Select an existing layer.');
    const limit = await enforceRateLimit({ namespace: 'separate-art-tools', identifier: user.id, max: 30, window: '5 m', windowMs: 300000 });
    if (!limit.success) return limit.response;

    // Each user can reopen the same tool result. A new review or selection
    // gets its own project so edits never overwrite the separated artwork.
    const hash = createHash('sha256').update(JSON.stringify([user.id, project.id, job.id, job.revision, target, key])).digest('hex');
    const id = [hash.slice(0, 8), hash.slice(8, 12), '8' + hash.slice(13, 16), 'a' + hash.slice(17, 20), hash.slice(20, 32)].join('-');
    const tool = tools[key];
    const href = tool.path + id + (key === 'edit' ? '?tool=ai-edit' : key === 'vectorize' ? '#vectorize' : '');
    const existing = await adminSupabase.from('projects').select('id').eq('user_id', user.id).eq('id', id).maybeSingle();
    if (existing.error) throw existing.error;
    if (existing.data) return Response.json({ href });
    const scale = sheetOutputScale(job);
    const assets = await store.assets(project.id, job.id, scale > 1);
    if (assets.job.revision !== job.revision) throw layerError('The selection changed. Open the tool again.', 409);
    const document = await layerOutputDocument(assets, scale);
    const png = await renderToolSource(document, target, scale);
    const url = await uploadToR2(png, 'projects/' + id + '/artwork.png', 'image/png');
    const name = [project.name, row?.name || (target === BACKGROUND_DESIGN ? target : 'Composition'), tool.label].join(' · ').slice(0, 100);
    const record = { id, user_id: user.id, name, trace_type: tool.type, original_image_url: url };
    if (key === 'edit') record.generated_image_url = url;
    if (key === 'vectorize') record.canvas_data = createLogoState(user.id, id, [{
      id: randomUUID(), operation: 'import', mode: 'image', style: 'minimalist', status: 'succeeded',
      createdAt: new Date().toISOString(), url, format: 'png',
    }]);
    const { error } = await adminSupabase.from('projects').insert(record);
    if (error && error.code !== '23505') throw error;
    return Response.json({ href });
  } catch (error) { return errorResponse(error); }
}
