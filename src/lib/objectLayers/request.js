import { authenticateRequest, getProjectAccess, PROJECT_ACCESS } from '@/lib/projectAccess';
import { layerError, pilotEnabled } from './review.mjs';

export async function objectProject(request) {
  if (!pilotEnabled) throw layerError('Object Layers PSD is available in local development.', 404);
  const params = new URL(request.url).searchParams;
  const id = params.get('project');
  if (!id || !/^[\w-]{1,80}$/.test(id)) throw layerError('Choose a project.', 400);
  const { user } = await authenticateRequest(request);
  if (!user) throw layerError('Sign in to open this project.', 401);
  const { project } = await getProjectAccess(user.id, id, {
    required: PROJECT_ACCESS.EDIT, select: 'id,name,user_id,created_at,trace_type,canvas_data,original_image_url,generated_image_url,upscaled_image_url',
  });
  if (!project) throw layerError('Project unavailable or access denied.', 403);
  return { project, params, user };
}

export function errorResponse(error) {
  if (error.status >= 400 && error.status <= 599) return Response.json({ error: error.message }, { status: error.status });
  console.error('[Object Layers PSD]', error.name, error.code || 'processing-error');
  return Response.json({ error: 'The object layer operation could not be completed.' }, { status: 500 });
}
