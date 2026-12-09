'use client';

import { useState } from 'react';
import { createClient } from '@/utils/supabase/client';
import styles from '../adobe.module.css';

export default function ConnectPanel({ pair, email }) {
  const [code, setCode] = useState('');
  const [working, setWorking] = useState(false);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState('');

  async function signIn() {
    setWorking(true);
    const callback = new URL('/api/auth/callback', window.location.origin);
    callback.searchParams.set('next', '/adobe-plugins/connect?pair=' + pair);
    try {
      const { error } = await createClient().auth.signInWithOAuth({ provider: 'google', options: { redirectTo: callback.href } });
      if (error) throw error;
    } catch {
      setError('Sign-in failed. Try again.');
      setWorking(false);
    }
  }

  async function approve(event) {
    event.preventDefault();
    setWorking(true);
    setError('');
    try {
      const response = await fetch('/api/adobe/v1/session', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'approve', id: pair, code }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not connect Photoshop.');
      setConnected(true);
    } catch (err) { setError(err.message); }
    finally { setWorking(false); }
  }

  if (connected) return <p className={styles.status} role="status">Photoshop is connected. Return to the Syncraft panel.</p>;
  return (
    <>
      {email ? (
        <>
          <p>Connect as <strong>{email}</strong>. Enter the eight-character code shown in Photoshop.</p>
          <form onSubmit={approve} className={styles.form}>
            <label htmlFor="pair-code">Connection code</label>
            <input id="pair-code" value={code} onChange={event => setCode(event.target.value.toUpperCase().replace(/[^0-9A-F]/g, ''))}
              maxLength={8} autoComplete="off" spellCheck={false} />
            <button type="submit" className={styles.primary} disabled={working || code.length !== 8}>Connect Photoshop</button>
          </form>
        </>
      ) : (
        <>
          <p>Sign in to the account you want to use in Photoshop.</p>
          <button className={styles.primary} onClick={signIn} disabled={working}>Continue with Google</button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
