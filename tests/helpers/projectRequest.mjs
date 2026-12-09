export function projectRequestStubs(adminSupabase) {
  return {
    async authenticateRequest(request) {
      const authorization = request.headers.get('authorization') || '';
      if (!authorization.startsWith('Bearer ')) return { user: null };
      const { data, error } = await adminSupabase.auth.getUser(authorization.slice(7).trim());
      return { user: error ? null : data.user };
    },
    scopedProjectOperation: () => null,
    updateProjectSource: (_request, query) => query,
  };
}
