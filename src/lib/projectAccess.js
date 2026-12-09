import { adminSupabase } from "@/lib/supabase";
import { canRetrySessionCheck } from "@/lib/authNavigation.mjs";

export const PROJECT_ACCESS = Object.freeze({
  OWNER: "owner",
  EDIT: "edit",
  VIEW: "view",
});

const ACCESS_RANK = { view: 1, edit: 2, owner: 3 };
const scopedRequests = new WeakMap();
export const PROJECT_RETENTION_MS = 3 * 24 * 60 * 60 * 1000;

// In-process adapters may reuse project handlers after authenticating a scoped
// session. Incoming HTTP headers and JSON cannot create a scoped request.
export function scopedProjectRequest(request, user, operationId = null) {
  scopedRequests.set(request, { user, operationId });
  return request;
}

export function scopedProjectOperation(request) {
  return scopedRequests.get(request)?.operationId ?? null;
}

export function updateProjectSource(request, query, project) {
  if (!scopedRequests.has(request)) return query;
  let match = query.eq('original_image_url', project.original_image_url);
  if (project.generated_image_url == null) match = match.is('generated_image_url', null);
  else match = match.eq('generated_image_url', project.generated_image_url);
  return match.select('id').maybeSingle().then(({ data, error }) => ({
    error: error || (!data && new Error('The artwork changed while processing. Reopen the project and try again.')),
  }));
}

export function projectExpiresAt(project) {
  if (!project?.created_at) return null;
  return new Date(new Date(project.created_at).getTime() + PROJECT_RETENTION_MS);
}

export function isProjectExpired(project) {
  const expiresAt = projectExpiresAt(project);
  return expiresAt ? expiresAt.getTime() <= Date.now() : false;
}

export async function authenticateRequest(request) {
  const scoped = scopedRequests.get(request);
  if (scoped) return { user: scoped.user, error: null };
  const header = request.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return { user: null, error: "Unauthorized" };

  if (!adminSupabase) return { user: null, error: "Session verification is temporarily unavailable.", unavailable: true };
  const { data: { user }, error } = await adminSupabase.auth.getUser(token);
  if (canRetrySessionCheck(error)) return { user: null, error: "Session verification is temporarily unavailable.", unavailable: true };
  if (error || !user) return { user: null, error: "Unauthorized" };
  return { user, error: null };
}

export async function getProjectAccess(userId, projectId, options = {}) {
  const { select = "*", required = PROJECT_ACCESS.VIEW } = options;
  const { data: project, error } = await adminSupabase
    .from("projects")
    .select(select)
    .eq("id", projectId)
    .maybeSingle();

  if (error || !project || isProjectExpired(project)) {
    return { project: null, access: null, error: "Project not found or expired" };
  }

  let access = null;
  if (project.user_id === userId) {
    access = PROJECT_ACCESS.OWNER;
  } else {
    const { data: collaboration } = await adminSupabase
      .from("project_collaborators")
      .select("role")
      .eq("project_id", projectId)
      .eq("user_id", userId)
      .maybeSingle();
    access = collaboration?.role || null;
  }

  if (!access || ACCESS_RANK[access] < ACCESS_RANK[required]) {
    return { project: null, access, error: "Project access denied" };
  }

  return { project, access, error: null };
}

