import Link from 'next/link';
import { adobeDownloadUrl } from '@/lib/adobe/config.mjs';
import styles from './adobe.module.css';

export const metadata = { title: 'Adobe plugins' };

export default function AdobePlugins() {
  const download = adobeDownloadUrl();
  return (
    <main className={styles.page}>
      <section className={styles.card}>
        <Link href="/workspace" className={styles.back}>← Syncraft workspace</Link>
        <h1>Syncraft for Photoshop</h1>
        <p>Extract garment artwork and logos from a reference, refine the result, and bring it into Photoshop.</p>
        {download
          ? <a className={styles.primary} href={download}>Download Photoshop plugin</a>
          : <p className={styles.status}>The installer is currently unavailable.</p>}
        <h2>Install and connect</h2>
        <ol>
          <li>Open the downloaded CCX with Creative Cloud Desktop.</li>
          <li>In Photoshop, open <strong>Plugins → Syncraft</strong>.</li>
          <li>Sign in and enter the code shown in the panel. Your existing projects and credits appear in Photoshop.</li>
        </ol>
        <p>Photoshop 2025 or later. Use Export SVG to take editable vector artwork into Illustrator.</p>
      </section>
    </main>
  );
}
