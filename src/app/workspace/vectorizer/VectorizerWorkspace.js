'use client';

import { reportCooldown, useRateCooldown } from '@/lib/useRateCooldown';
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Loader2 } from 'lucide-react';
import WorkspaceHeader from '@/components/WorkspaceHeader';
import AdobeAppIcon from '@/components/AdobeAppIcon';
import CreditAmount from '@/components/CreditAmount';
import { GenerationLogo } from '@/components/GenerationLoading';
import { LOGO_ACTIVE } from '@/lib/logoStudio.mjs';
import { CREDIT_COST } from '@/lib/pricing';
import { readApiResponse } from '@/lib/apiResponse.mjs';
import { createClient } from '@/utils/supabase/client';
import { AuthSessionError, fetchWithAuthRetry } from '@/utils/uploadClient';
import SplitViewCanvas from '../[id]/components/SplitViewCanvas';
import WorkspacePropertiesSidebar from '../[id]/components/WorkspacePropertiesSidebar';
import panelStyles from '../[id]/components/PropertiesPanel.module.css';
import ObjectLayersCreditBalance from '../[id]/layers/ObjectLayersCreditBalance';
import styles from './VectorizerWorkspace.module.css';

const API = '/api/logo-studio';
const MODEL_NAME = 'VELA Vectorizer Pro';

async function accessToken() {
  const { data: { session } } = await createClient().auth.getSession();
  if (!session) throw new AuthSessionError();
  return session.access_token;
}

async function requestProject(url, body) {
  const token = await accessToken();
  const init = body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  } : { cache: 'no-store' };
  const { response } = await fetchWithAuthRetry(url, init, token);
  const data = await readApiResponse(response);
  if (body) reportCooldown('vector', response, data);
  if (!response.ok || !data.project) throw new Error(data.error || 'Could not open this vectorizer project.');
  return data.project;
}

export default function VectorizerWorkspace({ initialProject }) {
  const pending = useRef(false);
  const [project, setProject] = useState(initialProject);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const source = project?.jobs.find(job => job.operation === 'import');
  const latest = project?.jobs.findLast(job => job.operation === 'vectorize');
  const activeJobId = LOGO_ACTIVE.includes(latest?.status) ? latest.id : null;
  const result = latest?.status === 'succeeded' ? latest : null;
  const generating = busy === 'vectorize' || Boolean(activeJobId);
  const phase = generating ? (latest?.status === 'saving' ? 'saving' : 'running') : result ? 'complete' : undefined;
  const readOnly = project?.access === 'view';
  const projectId = project?.id;

  useEffect(() => {
    if (!activeJobId || busy) return;
    let active = true;
    let timer;
    async function poll() {
      try {
        const next = await requestProject(API + '?' + new URLSearchParams({ id: projectId, job: activeJobId }));
        if (!active) return;
        setError('');
        setProject(next);
        const job = next.jobs.find(item => item.id === activeJobId);
        if (!LOGO_ACTIVE.includes(job?.status)) {
          window.dispatchEvent(new Event('syncraft:credits-updated'));
          return;
        }
      } catch (failure) {
        if (!active) return;
        setError(failure.message);
        if (failure instanceof AuthSessionError) return;
      }
      timer = setTimeout(poll, 3500);
    }
    timer = setTimeout(poll, 1500);
    return () => { active = false; clearTimeout(timer); };
  }, [activeJobId, busy, projectId]);

  async function run(operation, work) {
    if (pending.current || activeJobId) return;
    pending.current = true;
    setBusy(operation);
    setError('');
    try { await work(); } catch (failure) { setError(failure.message); }
    finally { pending.current = false; setBusy(''); }
  }

  function vectorize() {
    return run('vectorize', async () => {
      try {
        setProject(await requestProject(API, {
          operation: 'vectorize', projectId, sourceId: source.id, requestId: crypto.randomUUID(),
        }));
      } catch (failure) {
        const saved = await requestProject(API + '?' + new URLSearchParams({ id: projectId })).catch(() => null);
        if (saved && saved.revision > project.revision) setProject(saved);
        else throw failure;
      } finally {
        window.dispatchEvent(new Event('syncraft:credits-updated'));
      }
    });
  }

  function download() {
    return run('download', async () => {
      const { response } = await fetchWithAuthRetry(API + '/export', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, jobId: result.id, format: 'svg' }),
      }, await accessToken());
      if (!response.ok) throw new Error((await readApiResponse(response)).error || 'Could not download the SVG.');
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = `${project.name}.svg`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }

  const message = error || (!busy && latest?.error);
  const cooldown = useRateCooldown('vector');
  const canGenerate = Boolean(!cooldown && source && !readOnly && !generating && !busy && !result);
  const canDownload = Boolean(result && !busy);
  const activity = generating ? 'Vectorizing your artwork' : result ? 'Vector SVG ready' : 'Ready when you are';
  return <div className="app-container">
    <WorkspaceHeader title="Vectorizer" eyebrow="Vector workspace" actions={<ObjectLayersCreditBalance />} showAccount={false} />
    <main className="main-workspace main-workspace--editor">
      <div className="canvas-area">
        <SplitViewCanvas vectorOnly traceState={generating ? 'step3' : 'idle'}
          project={{ original_image_url: source?.url, svg_url: result?.url }}
          leftControls={<div className="workspace-project-title" title={project.name}>
            <span className={styles.projectName}>{project.name}</span>
          </div>} />
      </div>
      <WorkspacePropertiesSidebar title="Vectorizer Settings">
        <div className="workspace-properties">
          <div className={panelStyles.activitySection}>
            <span className={`${panelStyles.activityHeading} ${styles.heading}`}>Activity</span>
            <div className={panelStyles.activityEmpty} role="status">
              <p className={panelStyles.activityEmptyTitle}>{activity}</p>
              {!generating && !result && <p className={panelStyles.activityEmptyHint}>Tap the arrow to generate an SVG.</p>}
            </div>
          </div>
          <div data-sidebar-tools className={styles.section}>
            <div className={panelStyles.generationBar} data-sidebar-generation-bar data-generation-progress data-generation-phase={phase}>
              <div className={panelStyles.generationDetails} data-sidebar-panel-only>
                <span className={panelStyles.resolutionValue}>{generating ? 'Generating' : MODEL_NAME}</span>
                {!generating && <span className={panelStyles.creditCost}><CreditAmount amount={CREDIT_COST.logoVectorize} /></span>}
              </div>
              <button type="button" className={panelStyles.generateButton} disabled={!canGenerate} onClick={vectorize}
                aria-label={generating ? 'Generating' : `Generate SVG with ${MODEL_NAME} for ${CREDIT_COST.logoVectorize} credits`}
                title={generating ? 'Generating' : `${MODEL_NAME} · ${CREDIT_COST.logoVectorize} credits`} aria-busy={generating}>
                {generating ? <span className={styles.loadingIcon} aria-hidden="true"><GenerationLogo /></span> : (
                  <span className={panelStyles.generateCircle}>
                    {cooldown ? `${cooldown}s` : <ArrowUp size={20} strokeWidth={1.8} aria-hidden="true" />}
                  </span>
                )}
              </button>
            </div>
            {message && <p role="alert" data-sidebar-error title={message} className={styles.error}><span data-sidebar-label>{message}</span></p>}
          </div>
          <div data-sidebar-tools className={styles.exportSection}>
            <span data-sidebar-panel-only className={styles.heading}>Exportation</span>
            <div className="workspace-tool-list">
              <button type="button" className={styles.exportButton} disabled={!canDownload} onClick={download}
                aria-label="Export as SVG" title={result ? 'Download the saved vector' : 'Generate the Vector SVG first'}>
                {busy === 'download' ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <AdobeAppIcon app="ai" active={canDownload} />}
                <span data-sidebar-label>{busy === 'download' ? 'Preparing SVG…' : 'Export as SVG'}</span>
              </button>
            </div>
          </div>
        </div>
      </WorkspacePropertiesSidebar>
    </main>
  </div>;
}
