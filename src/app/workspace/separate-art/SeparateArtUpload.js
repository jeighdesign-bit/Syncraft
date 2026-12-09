'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, Upload } from 'lucide-react';
import WorkspaceHeader from '@/components/WorkspaceHeader';
import { trackEvent } from '@/lib/analytics.mjs';
import { readApiResponse } from '@/lib/apiResponse.mjs';
import { SEPARATE_ART_TOOL } from '@/lib/objectLayers/review.mjs';
import { MAX_DIRECT_UPLOAD_BYTES } from '@/lib/uploadPolicy.mjs';
import { createClient } from '@/utils/supabase/client';
import { AuthSessionError, fetchWithAuthRetry, uploadImageToStorage } from '@/utils/uploadClient';
import ObjectLayersCanvas from '../[id]/layers/ObjectLayersCanvas';
import ObjectLayersCreditBalance from '../[id]/layers/ObjectLayersCreditBalance';
import ObjectLayersGenerateButton from '../[id]/layers/ObjectLayersGenerateButton';
import ObjectLayersMenus from '../[id]/layers/ObjectLayersMenus';
import styles from '../[id]/layers/ObjectLayers.module.css';

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const uploadEvent = { tool: SEPARATE_ART_TOOL };

export default function SeparateArtUpload({ settings }) {
  const router = useRouter();
  const input = useRef(null);
  const uploading = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function upload(file) {
    if (uploading.current) return;
    if (!IMAGE_TYPES.includes(file.type)) {
      setError('Choose a PNG, JPG, or WebP image.');
      return;
    }
    if (file.size > MAX_DIRECT_UPLOAD_BYTES) {
      trackEvent('upload_failure', { ...uploadEvent, reason: 'file_too_large' });
      setError(`Choose an image up to ${MAX_DIRECT_UPLOAD_BYTES / (1024 * 1024)} MB.`);
      return;
    }

    uploading.current = true;
    setBusy(true);
    setError('');
    trackEvent('upload_start', { ...uploadEvent, source: 'separate_art_workspace' });
    try {
      const { data: { session } } = await createClient().auth.getSession();
      if (!session) throw new AuthSessionError();
      const imageUrl = await uploadImageToStorage(file, { token: session.access_token });
      const { response } = await fetchWithAuthRetry('/api/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageUrl,
          projectName: file.name.replace(/\.[^/.]+$/, ''),
          traceType: SEPARATE_ART_TOOL,
        }),
      }, session.access_token);
      const data = await readApiResponse(response);
      if (!response.ok || !data.projectId) throw new Error(data.details || data.error || 'Could not create your project. Please try again.');

      trackEvent('tool_selected', uploadEvent);
      trackEvent('upload_complete', uploadEvent);
      router.replace(`/workspace/${encodeURIComponent(data.projectId)}/layers`);
    } catch (error) {
      trackEvent('upload_failure', {
        ...uploadEvent,
        reason: error.code === 'AUTH_SESSION_EXPIRED' ? 'auth_session_expired' : 'project_creation_failed',
      });
      setError(error.message);
      uploading.current = false;
      setBusy(false);
    }
  }

  return <main className={styles.workspace}>
    <WorkspaceHeader title="Separate Art" eyebrow="Artwork workspace" actions={<ObjectLayersCreditBalance />} showAccount={false} />
    <div className={styles.layout}
      onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
      onDrop={event => {
        event.preventDefault();
        const file = event.dataTransfer.files[0];
        if (file) upload(file);
      }}>
      <ObjectLayersCanvas error={error} status={busy ? 'Opening artwork.' : 'Choose a flat artwork to begin.'}
        menuControls={<ObjectLayersMenus busy={busy} ready={false} />}
        generationControl={<ObjectLayersGenerateButton label={settings.velaPro ? 'VELA PRO' : 'VELA'}
          cost={settings.creditCost} disabled />}
        uploadControl={<button type="button" aria-label="Upload image" title="Upload image" disabled={busy}
          aria-busy={busy} onClick={() => input.current.click()}>
          {busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Upload aria-hidden="true" />}
        </button>} />
    </div>
    <input hidden type="file" ref={input} aria-label="Upload flat artwork for Separate Art" accept={IMAGE_TYPES.join(',')} onChange={event => {
      const file = event.target.files[0];
      event.target.value = '';
      if (file) upload(file);
    }} />
  </main>;
}
