import { createAdminClient } from '@/utils/supabase/service';
import { createHash, randomUUID } from 'node:crypto';

export async function reserveGeneration({ company, keyId, operation, image, mode, cost }) {
  const fingerprint = createHash('sha256').update(JSON.stringify([mode, image, cost])).digest('hex');
  const { data, error } = await createAdminClient().rpc('reserve_b2b_generation', {
    company, key_id: keyId, operation: operation || randomUUID(), fingerprint,
    endpoint: 'v1/generate[' + mode + ']', cost,
  });
  if (error || !data?.status) throw new Error('Reservation unavailable');
  return data;
}

export async function settleGeneration(receipt, url, providerCost) {
  const { data, error } = await createAdminClient().rpc('settle_b2b_generation', {
    receipt, output_url: url, provider_cost: providerCost,
  });
  if (error || data !== (url ? 'success' : 'failed')) throw new Error('Settlement unavailable');
}
