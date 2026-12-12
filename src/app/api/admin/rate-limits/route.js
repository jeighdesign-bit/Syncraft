import { authenticateAdminRequest } from '@/lib/adminAuth';
import { rateSummary } from '@/lib/rateLimit';

export async function GET(request) {
  const admin = await authenticateAdminRequest(request);
  if (!admin.user) return Response.json({ error: admin.error }, { status: admin.status });
  const hours = Number(new URL(request.url).searchParams.get('hours'));
  if (![1, 24, 168].includes(hours)) return Response.json({ error: 'Invalid period' }, { status: 400 });
  try {
    return Response.json(await rateSummary(hours), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return Response.json({ error: 'Rate limit monitoring is unavailable.' }, { status: 503 });
  }
}
