import Link from 'next/link';
import { createClient } from '@/utils/supabase/server';
import { adobePluginsEnabled, UUID } from '@/lib/adobe/config.mjs';
import ConnectPanel from './ConnectPanel';
import styles from '../adobe.module.css';

export const metadata = {
  title: 'Connect Photoshop',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function ConnectPage({ searchParams }) {
  const { pair } = await searchParams;
  const available = adobePluginsEnabled() && typeof pair === 'string' && UUID.test(pair);
  let email = null;
  if (available) {
    const supabase = await createClient();
    const { data } = await supabase.auth.getUser();
    email = data.user?.email || null;
  }
  return (
    <main className={styles.page}>
      <section className={styles.card}>
        <Link href="/adobe-plugins" className={styles.back}>← Adobe plugins</Link>
        <h1>Connect Photoshop</h1>
        {available ? <ConnectPanel pair={pair} email={email} />
          : <p>Start a new connection from the Syncraft panel in Photoshop.</p>}
      </section>
    </main>
  );
}
