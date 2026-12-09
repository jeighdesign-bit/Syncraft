'use client';

import { useEffect, useState } from 'react';
import AccountCreditMenu from '@/components/AccountCreditMenu';
import { createClient } from '@/utils/supabase/client';

export default function ObjectLayersCreditBalance() {
  const [credits, setCredits] = useState(null);

  useEffect(() => {
    const client = createClient();
    let request;

    async function refresh() {
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      const result = await client.auth.getSession().catch(() => null);
      if (signal.aborted || !result || result.error) return;
      const userId = result.data.session?.user?.id;
      if (!userId) {
        setCredits(null);
        return;
      }

      const { data } = await client.from('profiles').select('credits').eq('id', userId).abortSignal(signal).single();
      if (!signal.aborted && data) setCredits(data.credits);
    }

    refresh();
    window.addEventListener('syncraft:credits-updated', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      request?.abort();
      window.removeEventListener('syncraft:credits-updated', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);

  return <AccountCreditMenu credits={credits} />;
}
