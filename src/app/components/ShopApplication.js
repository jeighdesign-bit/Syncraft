'use client';

import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, ImagePlus, X } from 'lucide-react';
import { communityFetch } from '@/utils/communityClient';
import { compressImageClientSide } from '@/utils/imageUtils';
import { manilaDate, shopDetails, shopStatus, slots } from '@/lib/shopSpotlight.mjs';
import ShopBanner from './ShopBanner';
import styles from './ShopApplication.module.css';

const api = '/api/shop-applications';
const labels = { logo: 'Shop logo', product: 'Product photo', detail: 'Detail photo' };
const blank = { business_name: '', location: '', description: '', website: '', contact_email: '' };

function handleFileDrag(event) {
  event.stopPropagation();
  if (event.target.type !== 'file') event.preventDefault();
}

function ImageField({ slot, onImage }) {
  const [url, setUrl] = useState('');
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  return <label className={styles.upload}>
    {url ? <img src={url} alt="" /> : <ImagePlus size={21} />}
    {labels[slot]}
    <input type="file" name={slot} required accept="image/jpeg,image/png,image/webp" onChange={event => {
      const input = event.target;
      const file = input.files[0];
      const valid = file && ['image/jpeg','image/png','image/webp'].includes(file.type) && file.size <= 10 * 1024 ** 2;
      input.setCustomValidity(valid ? '' : 'Choose a JPG, PNG or WebP up to 10 MB.');
      if (!valid) input.reportValidity();
      const next = valid ? URL.createObjectURL(file) : '';
      setUrl(next);
      onImage(next);
    }} />
  </label>;
}

export default function ShopApplication({ onClose, onChange }) {
  const ref = useRef(null);
  const [record, setRecord] = useState(null);
  const [draft, setDraft] = useState(blank);
  const [images, setImages] = useState({});
  const [mode, setMode] = useState('loading');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    let active = true;
    communityFetch(api + '?mine=1').then(r => r.json()).then(({ application }) => {
      if (!active) return;
      setRecord(application);
      if (application) setDraft(application);
      setMode(application && application.status !== 'withdrawn' ? 'status' : 'form');
    }).catch(err => { if (active) setError(err.message); });
    return () => { active = false; dialog.close(); };
  }, []);

  async function submit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setError('');
    setBusy(true);
    try {
      shopDetails({ ...draft, businessName: draft.business_name, consent: data.has('consent') });
      if (record) data.set('revision', record.revision);
      for (const slot of slots) {
        const file = data.get(slot);
        if (file.size > 1200000) data.set(slot, await compressImageClientSide(file, 1100, .9));
      }
      await communityFetch(api, { method: 'POST', body: data });
      setMode('success');
      onChange();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function withdraw() {
    setBusy(true);
    setError('');
    try {
      await communityFetch(api, { method: 'DELETE', body: JSON.stringify({ revision: record.revision }) });
      setMode('withdrawn');
      onChange();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  const status = record && shopStatus(record);
  function field(name, label, maxLength, placeholder, type = 'text') {
    return <label className={styles.field}>{label}
      <input required type={type} name={name === 'business_name' ? 'businessName' : name}
        value={draft[name]} maxLength={maxLength} placeholder={placeholder}
        onChange={e => setDraft({ ...draft, [name]: e.target.value })} />
    </label>;
  }

  return <dialog ref={ref} aria-labelledby="shop-heading" className={styles.modal}
    onDragOver={handleFileDrag} onDrop={handleFileDrag}
    onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <header className={styles.header}>
      <h2 id="shop-heading">Feature your print shop</h2>
      <button type="button" disabled={busy} aria-label="Close application" onClick={onClose}><X size={19} /></button>
    </header>
    {mode === 'loading' && !error && <p role="status">Loading your application…</p>}
    {mode === 'form' && <form onSubmit={submit} className={styles.form}>
      <fieldset disabled={busy} className={styles.fields}>
        <div className={styles.row}>
          {field('business_name', 'Shop name', 50, 'Your business name')}
          {field('location', 'Location', 60, 'City or province')}
        </div>
        {field('description', 'What do you print?', 100, 'Custom jerseys, team uniforms and banners')}
        {field('website', 'Facebook page or website', 500, 'https://facebook.com/yourshop')}
        {field('contact_email', 'Contact email · Private', 254, 'For the Syncraft team only', 'email')}
        <div className={styles.uploads}>
          {slots.map(slot => <ImageField key={slot} slot={slot} onImage={url => setImages(prev => ({ ...prev, [slot]: url }))} />)}
        </div>
        <small>JPG, PNG or WebP · Up to 10 MB each</small>
      </fieldset>
      <div className={styles.preview}>
        <h3>Live preview</h3>
        <ShopBanner preview shop={{ ...draft, images }} />
        <p>Our team reviews every application before scheduling a feature. Check back here for your status.</p>
      </div>
      <fieldset disabled={busy} className={styles.fields}>
        <label className={styles.consent}>
          <input type="checkbox" required name="consent" value="true" />
          I represent this shop and authorize Syncraft to display these images and shop details in the workspace.
        </label>
        <button className={styles.action} type="submit">{busy ? 'Submitting…' : 'Submit application'}</button>
      </fieldset>
    </form>}
    {mode === 'status' && <div className={styles.status}>
      <h3>{({pending:'Pending review',scheduled:'Scheduled',live:'Live in the workspace',expired:'Feature ended',rejected:'Application declined'})[status]}</h3>
      <ShopBanner preview shop={record} />
      {record.review_note && <p>Reviewer feedback · {record.review_note}</p>}
      {record.starts_at && <p>{manilaDate(Date.parse(record.starts_at))} through {manilaDate(Date.parse(record.ends_at) - 1)} · Philippine time</p>}
      {['expired','rejected'].includes(status)
        ? <button className={styles.action} onClick={() => setMode('form')}>Apply again</button>
        : <button className={styles.secondary} onClick={() => setMode('confirm')}>Withdraw application</button>}
    </div>}
    {mode === 'confirm' && <div className={styles.status}>
      <h3>Withdraw this application?</h3><p>This will cancel any scheduled or active placement.</p>
      <button disabled={busy} className={styles.action} onClick={withdraw}>Confirm withdrawal</button>
      <button disabled={busy} className={styles.secondary} onClick={() => setMode('status')}>Keep application</button>
    </div>}
    {['success','withdrawn'].includes(mode) && <div className={styles.status} role="status">
      <CheckCircle2 size={32} color="var(--accent)" />
      <h3>{mode === 'success' ? 'Application submitted' : 'Application withdrawn'}</h3>
      <p>{mode === 'success' ? 'Your shop is pending review. Open Get Featured anytime to check its status.' : 'Your shop is no longer scheduled for display.'}</p>
      <button className={styles.action} onClick={onClose}>Done</button>
    </div>}
    {error && <p className={styles.error} role="alert">{error}</p>}
  </dialog>;
}
