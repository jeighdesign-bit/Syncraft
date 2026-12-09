import { adminSupabase } from '@/lib/supabase';
import { failure } from './session';

export const operationActions = ['extract', 'remove-bg', 'extend', 'vector'];
const operations = () => adminSupabase.from('adobe_plugin_operations');
const fields = 'request_id,project_id,action,status,error,created_at';

function receipt(row) {
  if (!row) return null;
  const interrupted = row.status === 'running' && Date.now() - Date.parse(row.created_at) > 7 * 60_000;
  return { id: row.request_id, action: row.action, status: interrupted ? 'interrupted' : row.status, error: row.error };
}

export async function latestOperation(user, projectId, requestId) {
  let query = operations().select(fields).eq('user_id', user.id).eq('project_id', projectId);
  if (requestId) query = query.eq('request_id', requestId);
  const { data, error } = await query.order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error('Could not check the desktop operation.');
  return receipt(data);
}

export async function reserveOperation(user, project, { requestId, action }) {
  const { data, error } = await operations().insert({
    request_id: requestId, user_id: user.id, project_id: project.id, action,
  }).select(fields).single();
  if (!error) return { operation: receipt(data), start: true };
  if (error.code === '23505') {
    const existing = await latestOperation(user, project.id, requestId);
    if (existing?.action === action) return { operation: existing, start: false };
    return { response: failure(409, 'This project already has a desktop operation. Reopen it to check the status.') };
  }
  return { response: failure(503, 'Could not start the operation.') };
}

export async function finishOperation(user, id, execute) {
  let status = 'failed';
  let error = 'The operation could not finish. Check your project and credit balance before retrying.';
  try {
    const response = await execute();
    if (response.ok) {
      status = 'succeeded';
      error = null;
    } else {
      const data = await response.json().catch(() => null);
      if (data?.error === 'INSUFFICIENT_CREDITS') error = 'You need more credits for this action.';
      else if (response.status < 500 && typeof (data?.message || data?.error) === 'string') {
        error = (data.message || data.error).slice(0, 300);
      }
      if (data?.refunded) error += ' Your credits were refunded.';
    }
  } catch (cause) {
    console.error('[Adobe operation]', { code: cause?.code, name: cause?.name });
    // A thrown transport error can happen after the provider accepted a request.
    // Leave the receipt for reconciliation rather than opening it to a replay.
    return;
  }
  const saved = await operations().update({ status, error }).eq('user_id', user.id).eq('request_id', id).eq('status', 'running');
  if (saved.error) console.error('[Adobe operation] Unable to save receipt', saved.error.code);
}
