'use client';

import { useEffect, useState } from 'react';
import styles from './admin.module.css';

export default function RateLimits({ supabase }) {
  const [hours, setHours] = useState(24);
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState(null);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    async function load() {
      setSummary(null);
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) throw Error();
        const response = await fetch('/api/admin/rate-limits?hours=' + hours, {
          signal: controller.signal, cache: 'no-store',
          headers: { Authorization: 'Bearer ' + session.access_token },
        });
        if (!response.ok) throw Error();
        const result = await response.json();
        if (!controller.signal.aborted) setSummary(result);
      } catch {
        if (!controller.signal.aborted) setSummary({ error: true });
      }
    }
    load();
    return () => controller.abort();
  }, [open, hours, revision, supabase]);

  return <details className={styles.panel} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Rate limits</summary>
    <div className={styles.businessHeading}>
      <p className={styles.kicker}>{summary && !summary.error && (summary.monitor ? 'Monitoring proposed limits' : 'Enforcing limits')}</p>
      <div className={styles.rowActions}>
        <select aria-label="Rate limit period" className={styles.actionButton} value={hours} onChange={e => setHours(Number(e.target.value))}>
          <option value="1">Last hour</option><option value="24">Last 24 hours</option><option value="168">Last 7 days</option>
        </select>
        <button type="button" className={styles.actionButton} onClick={() => refresh(n => n + 1)}>Refresh</button>
      </div>
    </div>
    {!summary ? <p>Loading activity…</p> : summary.error ? <p>Could not load activity. Check your admin session and Redis connection.</p> : <>
      <div className={styles.businessMetrics}>
        {Object.entries({ 'Blocked requests': summary.blocked, 'Would be blocked': summary.observed,
          'Affected accounts': summary.affected, 'Active now': summary.active,
          'Provider 429s': summary.provider, 'Local limiter errors': summary.unavailable }).map(([label, count]) =>
          <div key={label}><p className={styles.rowMeta}>{label}</p><strong>{count.toLocaleString()}</strong></div>)}
      </div>
      <p>Most limited · {summary.features.map(([feature,n]) => feature + ' (' + n + ')').join(', ') || 'No requests limited'}</p>
      <small className={styles.rowMeta}>{summary.local ? 'Local instance only. ' : ''}{summary.capped ? 'Latest 10,000 events. ' : ''}
        Account counts exclude IP-only events. Provider counts cover instrumented calls. Limiter errors are local to this server.</small>
    </>}
  </details>;
}
