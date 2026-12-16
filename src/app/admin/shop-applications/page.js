'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { communityFetch } from '@/utils/communityClient';
import { shopStatus, manilaDate } from '@/lib/shopSpotlight.mjs';
import ShopBanner from '@/app/components/ShopBanner';
import styles from '@/app/components/ShopApplication.module.css';

const endpoint = '/api/admin/shop-applications';

function Review({ shop, refresh }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reject, setReject] = useState(false);
  const status = shopStatus(shop);
  async function decide(event) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError('');
    try {
      await communityFetch(endpoint, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...data, id: shop.id, revision: shop.revision, status: reject ? 'rejected' : 'approved' }),
      });
      refresh(reject ? 'Application declined.' : 'Schedule saved.');
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  return <article>
    <div className={styles.preview}><ShopBanner shop={shop} preview /></div>
    <form onSubmit={decide}>
      <strong>{status.toUpperCase()} · Updated {manilaDate(Date.parse(shop.updated_at))}</strong>
      <a href={shop.website} target="_blank" rel="noopener noreferrer">{shop.website}</a>
      <a href={'mailto:' + encodeURIComponent(shop.contact_email)}>{shop.contact_email}</a>
      {status === 'rejected' ? <p>{shop.review_note}</p> : <>
        {reject ? <label>Reason shown to applicant
          <textarea name="note" required maxLength={500} rows={3} />
        </label> : <>
          <div className={styles.row}>
            <label>Start date<input required type="date" name="start"
              defaultValue={shop.starts_at ? manilaDate(Date.parse(shop.starts_at)) : manilaDate()} /></label>
            <label>Last day<input required type="date" name="end" min={manilaDate()}
              defaultValue={shop.ends_at ? manilaDate(Date.parse(shop.ends_at) - 1) : ''} /></label>
          </div>
          <small>Philippine time · Both dates included. A start date of today makes the shop eligible immediately.</small>
        </>}
        <div className={styles.row}>
          <button className={styles.action} disabled={busy}>{reject ? 'Confirm rejection' : shop.status === 'approved' ? 'Update schedule' : 'Approve & schedule'}</button>
          <button type="button" className={styles.secondary} disabled={busy}
            onClick={() => { setReject(!reject); setError(''); }}>{reject ? 'Cancel' : shop.status === 'approved' ? 'Stop feature' : 'Reject'}</button>
        </div>
      </>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
    </form>
  </article>;
}

export default function ShopApplications() {
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState('0');
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState(null);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let active = true;
    setResult(null);
    communityFetch(endpoint + '?page=' + page + '&pending=' + filter)
      .then(res => res.json()).then(body => { if (active) setResult(body); })
      .catch(err => { if (active) setResult({ error: err.message }); });
    return () => { active = false; };
  }, [page, filter, version]);
  function refresh(message) { setMessage(message); setVersion(n => n + 1); }
  return <div className={styles.admin}><main>
    <Link href="/admin">← Admin dashboard</Link>
    <h1>Shop applications</h1>
    <div className={styles.row}>
      <select aria-label="Filter applications" value={filter} onChange={e => { setFilter(e.target.value); setPage(0); }}>
        <option value="0">All applications</option><option value="1">Pending review</option>
      </select>
      <button className={styles.secondary} onClick={() => refresh('')}>Refresh</button>
      {page > 0 && <button className={styles.secondary} onClick={() => setPage(page - 1)}>Previous</button>}
      {result?.more && <button className={styles.secondary} onClick={() => setPage(page + 1)}>Next</button>}
      <span role="status">{!result ? 'Loading…' : message}</span>
    </div>
    {result?.error && <p role="alert" className={styles.error}>{result.error}</p>}
    {result?.applications?.length === 0 && <p style={{marginTop:24}}>No applications to review.</p>}
    {result?.applications?.map(shop => <Review key={shop.revision} shop={shop} refresh={refresh} />)}
  </main></div>;
}
