'use client';

import { reportCooldown } from '@/lib/useRateCooldown';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import BackToWorkspace from '@/components/BackToWorkspace';
import WorkspaceHeader from '@/components/WorkspaceHeader';
import { getWorkspaceMode } from '@/lib/workspaceMode';
import { waitForTraceUpscale } from '@/lib/traceUpscaleClient.mjs';
import { needsRecoveredDesignUpgrade, needsBackgroundObjectUpgrade, needsFreshVelaSheet, VELA_DESIGN_VERSION } from '@/lib/objectLayers/review.mjs';
import { sheetPartBounds } from '@/lib/objectLayers/sheetLayout.mjs';
import { createClient } from '@/utils/supabase/client';
import { artworkExportName } from '@/lib/artworkExport.mjs';
import ObjectLayersReview from './ObjectLayersReview';
import ObjectLayersCanvas from './ObjectLayersCanvas';
import ObjectLayersCreditBalance from './ObjectLayersCreditBalance';
import ObjectLayersGenerateButton from './ObjectLayersGenerateButton';
import ObjectLayersMenus from './ObjectLayersMenus';
import styles from './ObjectLayers.module.css';

const STARTING_GENERATION = 'Starting generation…';

export default function ObjectLayersWorkspace({ projectId, initialSettings }) {
  const router = useRouter();
  const [client] = useState(createClient);
  const [project, setProject] = useState(null);
  const projectHref = project?.standalone ? '/workspace' : '/workspace/' + encodeURIComponent(projectId);
  const [jobs, setJobs] = useState([]), [job, setJob] = useState(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [preview, setPreview] = useState(null), [sourceImage, setSourceImage] = useState(null);
  const [busy, setBusy] = useState('Opening artwork…'), [error, setError] = useState('');
  const file = useRef(null), editor = useRef(null), activeRequest = useRef(false);
  const [generationFailure, setGenerationFailure] = useState(null);
  const [statusErrorJob, setStatusErrorJob] = useState(null);
  const [openAttempt, setOpenAttempt] = useState(0);
  const [statusAttempt, setStatusAttempt] = useState(0);
  const call = useCallback(async (query, init = {}, endpoint = '/api/object-layers') => {
    const { data: { session } } = await client.auth.getSession();
    if (!session) throw new Error('Sign in to open your artwork.');
    const url = endpoint + '?' + new URLSearchParams({ project: projectId, ...query });
    const response = await fetch(url, { ...init, cache: 'no-store', headers: { ...init.headers, Authorization: 'Bearer ' + session.access_token } });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      if (query.action === 'separate') reportCooldown('separate', response, payload);
      throw Object.assign(new Error(payload.message || payload.error || 'The request failed. Please try again.'), { status: response.status, code: payload.code || payload.error });
    }
    return response;
  }, [client, projectId]);

  const showJob = useCallback(next => {
    setJob(next);
    setJobs(list => [next, ...list.filter(item => item.id !== next.id)]);
  }, []);
  const syncJob = useCallback(updated => {
    setJob(current => current?.id === updated.id && current.revision < updated.revision ? updated : current);
    setJobs(list => list.map(item => item.id === updated.id && item.revision < updated.revision ? updated : item));
    if (updated.engine === 'vela' && updated.state === 'ready') {
      setPreview(current => {
        if (current?.jobId !== updated.id || !current.parts || !current.loadPart) return current;
        const { width, height } = updated;
        const parts = updated.objects.map(part => sheetPartBounds(part, 1));
        if (width === current.width && height === current.height && parts.length === current.parts.length &&
            parts.every((part, index) => Object.keys(part).every(key => part[key] === current.parts[index][key]))) return current;
        return { ...current, width, height, parts };
      });
    }
  }, []);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const { signal } = controller;
    async function open() {
      const data = await (await call({}, { signal })).json();
      if (!active) return;
      setProject(data); setJobs(data.jobs);
      const saved = data.jobs.find(item => item.engine === 'vela') || data.jobs[0];
      if (saved) {
        if (saved.engine === 'vela') { setJob(saved); return; }
        const next = await (await call({ action: 'prepare', source: 'saved', job: saved.id }, { method: 'POST', signal })).json();
        if (active) showJob(next);
        return;
      }
      if (!data.sources.length) return;
      if (!data.standalone && !data.sources.some(item => item.key === 'upscaled')) {
        setBusy('Upscaling artwork…');
        await waitForTraceUpscale({
          signal,
          request: async (action, signal) => (await call({}, {
            method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ projectId, action }),
          }, '/api/trace-upscale')).json(),
          onProgress: progress => { if (active) setBusy(progress.message); },
        });
      }
      if (!active) return;
      const source = data.standalone ? 'original' : 'upscaled';
      setBusy(data.standalone ? 'Opening uploaded artwork…' : 'Opening HD artwork…');
      const next = await (await call({ action: 'prepare', layout: 'original', source }, { method: 'POST', signal })).json();
      if (active) showJob(next);
    }
    open().catch(e => { if (active) setError(e.message); }).finally(() => { if (active) setBusy(''); });
    return () => { active = false; controller.abort(); };
  }, [call, showJob, projectId, openAttempt]);

  const id = job?.id, state = job?.state;
  const currentSource = sourceImage && sourceImage.id === id ? sourceImage : null;
  const sourceId = id;
  useEffect(() => {
    if (!sourceId) return;
    const controller = new AbortController();
    let url;
    async function loadSource() {
      const response = await call({ job: sourceId, view: 'source' }, { signal: controller.signal });
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setSourceImage({ id: sourceId, url });
    }
    loadSource().catch(e => { if (!controller.signal.aborted) setSourceImage({ id: sourceId, error: e.message }); });
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [call, sourceId]);

  const needsUpgrade = needsRecoveredDesignUpgrade(job) || needsBackgroundObjectUpgrade(job) || Boolean(state === 'ready' && job.savedCompositionAttempt &&
    job.objects[0]?.originalLayout && !job.objects[0].packedBackdropChecked);
  useEffect(() => {
    if (!id) return;
    let active = true, timer;
    async function load() {
      if (state === 'ready') {
        if (needsUpgrade && !editor.current?.pending) {
          try {
            const updated = await (await call({ action: 'upgrade-design', job: id }, { method: 'POST' })).json();
            if (updated.id !== id) {
              // Refresh the parent version's scan marker as well, so choosing
              // the previous layout opens its edits and export directly.
              const refreshed = await (await call({})).json();
              if (active) {
                setJobs(refreshed.jobs);
                if (!editor.current?.pending) setJob(updated);
              }
            } else if (active) showJob(updated);
            return;
          } catch (error) {
            if (!active) return;
            fail(error);
          }
        }
        const result = await (await call({ job: id, view: 'preview', resolution: 'native' })).json();
        if (active) setPreview({ ...result, jobId: id, loadPart: async (part, signal) => {
          const response = await call({ job: id, view: 'layer', part }, { signal });
          return response.blob();
        } });
      }
    }
    let pollFailures = 0;
    async function poll() {
      try {
        const updated = await (await call({ job: id })).json();
        if (!active) return;
        pollFailures = 0;
        if (updated.state === 'running') {
          setJob(updated);
          timer = setTimeout(poll, 3000);
        }
        else {
          if (updated.state === 'ready') window.dispatchEvent(new Event('syncraft:credits-updated'));
          setError(''); showJob(updated);
        }
      } catch (e) {
        if (!active) return;
        const transient = e instanceof TypeError || [401, 408, 429].includes(e.status) || e.status >= 500;
        if (transient && pollFailures < 3) {
          timer = setTimeout(poll, 2000 * 2 ** pollFailures);
          pollFailures += 1;
        } else fail(e);
      }
    }
    function fail(e) { if (active) { setStatusErrorJob(id); setError(e.message); } }
    setStatusErrorJob(null);
    load().catch(fail);
    if (state === 'running') poll();
    return () => { active = false; clearTimeout(timer); };
  }, [call, id, state, needsUpgrade, showJob, statusAttempt]);

  function retryLoading() {
    setError('');
    if (id) {
      setStatusAttempt(attempt => attempt + 1);
    } else {
      setBusy('Opening artwork…');
      setOpenAttempt(attempt => attempt + 1);
    }
  }

  async function action(message, fn) {
    if (activeRequest.current) return;
    activeRequest.current = true; setError(''); setBusy(message);
    try { await fn(); } catch (e) { setError(e.message); }
    finally { activeRequest.current = false; setBusy(''); }
  }
  function prepare(source, attachment) {
    return action('Opening artwork…', async () => {
      await editor.current?.leave();
      const next = await (await call({ action: 'prepare', layout: 'original', source, ...(source === 'saved' ? { job: id } : {}) }, { method: 'POST', body: attachment })).json();
      showJob(next);
    });
  }
  function download(format) {
    const label = format === 'jpg' ? 'JPEG' : format.toUpperCase();
    return action('Preparing ' + label + '…', async () => {
      const saved = state === 'ready' ? await editor.current.flush() : null;
      const query = { job: id, ...(saved && { revision: saved.revision }) };
      const psd = format === 'psd';
      const response = psd
        ? await call({ ...query, resolution: 'output' }, { method: 'POST' }, '/api/prepare-object-psd')
        : await call({ ...query, action: 'export-image', format }, { method: 'POST' });
      const url = URL.createObjectURL(await response.blob()), link = document.createElement('a');
      link.href = url; link.download = artworkExportName(project.name) + (psd ? '_Object_Layers.psd' : '.' + format);
      link.click(); setTimeout(() => URL.revokeObjectURL(url), 30000);
    });
  }
  function openTool(tool, label, target) {
    return action('Opening ' + label + '…', async () => {
      const saved = await editor.current.flush();
      const response = await call({ tool, target, job: id, revision: saved.revision }, { method: 'POST' }, '/api/object-layers/tool');
      const { href } = await response.json();
      router.push(href);
    });
  }
  const needsFreshSheet = needsFreshVelaSheet(job);
  const usesNanoBanana = project?.separationVelaPro ?? initialSettings.velaPro;
  const providerLabel = usesNanoBanana ? 'VELA PRO' : 'VELA';
  const canRepair = !usesNanoBanana && state === 'failed' && Boolean(job.repairAttempt);
  const hasSavedSheet = !usesNanoBanana && state === 'failed' && Boolean(job.savedCompositionAttempt) && !needsFreshSheet && !canRepair;
  const artworkActions = [
    ...(project?.sources ?? []).filter(item => item.key === 'upscaled')
      .map(item => ({ key: 'source-' + item.key, label: 'Open ' + item.label.toLowerCase() })),
    ...jobs.map((item, index) => item.id !== id && {
      key: item.id,
      label: `Open ${item.label} · ${item.width} × ${item.height} · ${jobs.length - index}/${jobs.length}`,
    }),
    (hasSavedSheet || canRepair) && { key: 'regenerate', label: 'Regenerate layers' },
    job && job.engine !== 'vela' && { key: 'convert', label: 'Prepare artwork layers' },
    job?.engine === 'vela' && state === 'ready' && !job.objects[0]?.objectFrame && !job.objects[0]?.sheetArrangement && !job.objects[0]?.originalLayout && job.objects.length > 1 &&
      { key: 'frame', label: 'Restore original layout' },
    !usesNanoBanana && job?.engine === 'vela' && (job.objects[0]?.sourceRecovered || job.design_version < VELA_DESIGN_VERSION) &&
      { key: 'convert', label: 'Prepare another separation attempt' },
    project && !project.sources.length && { key: 'attached', label: 'Attach flat artwork' },
  ].filter(Boolean);

  function chooseArtworkAction(value) {
    setError('');
    if (value === 'attached') file.current.click();
    else if (value === 'regenerate') separate(true);
    else if (value === 'convert') prepare('saved');
    else if (value === 'frame') action('Preparing artwork layers.', async () => {
      await editor.current?.flush();
      const next = await call({ action: 'object-frame', layout: 'original', job: id }, { method: 'POST' });
      showJob(await next.json());
    });
    else if (value.startsWith('source-')) prepare(value.slice(7));
    else action('Opening artwork.', async () => {
      await editor.current?.leave();
      const updated = await (await call({ job: value })).json();
      syncJob(updated);
      setJob(updated);
    });
  }
  const ready = !!id && state === 'ready' && preview?.jobId === id;
  const canGenerate = job?.engine === 'vela' && ['prepared', 'failed'].includes(state);
  let generationPhase;
  if (busy === STARTING_GENERATION) generationPhase = 'starting';
  else if (statusErrorJob !== id) {
    if (state === 'running') generationPhase = job.generationStage || 'starting';
    else if (state === 'ready' && !ready) generationPhase = 'opening';
  }
  const generationLoading = Boolean(generationPhase);
  const savedRetryLabel = job?.message?.startsWith('Background Remover') ? 'Retry background removal' : 'Retry arrangement';
  const repairLabel = job?.message?.startsWith('Background Remover') ? 'Retry background removal' : 'Repair layers';
  const generateLabel = generationLoading ? providerLabel : canRepair ? repairLabel : hasSavedSheet ? savedRetryLabel
    : state === 'failed' ? (usesNanoBanana && job.resumeSeparation ? 'Resume separation' : 'Retry separation') : providerLabel;
  const generationCost = project?.separationCreditCost ?? initialSettings.creditCost;
  const canExport = ready || (state !== 'ready' && Boolean(currentSource?.url));
  const onExport = canExport ? download : undefined;
  const requestError = generationFailure?.id === id ? generationFailure?.message : '';
  const generationError = generationLoading ? '' : requestError || (state === 'failed' ? job.message || 'Separation failed. Try again.' : '');
  const billingNotice = generationLoading ? '' : requestError && generationFailure.code === 'INSUFFICIENT_CREDITS' ? requestError
    : state === 'failed' && job.awaitingPayment ? job.message : '';
  function separate(fresh = false, repair = false) {
    return action(STARTING_GENERATION, async () => {
      setGenerationFailure(null);
      try {
        const response = await call({ action: 'separate', job: id, layout: 'original', ...(fresh ? { fresh: '1' } : {}),
          ...(repair ? { repair: '1' } : {}) }, { method: 'POST' });
        const updated = await response.json();
        if (updated.state === 'ready') window.dispatchEvent(new Event('syncraft:credits-updated'));
        showJob(updated);
      } catch (e) {
        setGenerationFailure({ id, message: e.message, code: e.code });
      }
    });
  }
  const generationControl = <ObjectLayersGenerateButton
    label={generateLabel} cost={generationCost} disabled={!!busy || !canGenerate} phase={generationPhase} ready={ready}
    onClick={() => separate(!canRepair && Boolean(needsFreshSheet), canRepair)} />;
  const mode = getWorkspaceMode(project);
  return <main className={styles.workspace}>
    <WorkspaceHeader title="Separate Art" eyebrow={project?.standalone ? 'Artwork workspace' : mode.title} accent={mode.accent}
      actions={<ObjectLayersCreditBalance />} showAccount={false}
      backLink={<BackToWorkspace href={projectHref} onNavigate={e => {
        if (!editor.current?.pending) return;
        e.preventDefault();
        action('Saving layer edits.', async () => { await editor.current?.leave(); router.push(projectHref); });
      }}>{project?.standalone ? 'Back to workspace' : 'Back to project'}</BackToWorkspace>} />
    <input hidden ref={file} aria-label="Original flat file" type="file" accept="image/png,image/jpeg,image/webp,image/avif" onChange={event => {
      const attachment = event.target.files[0];
      event.target.value = '';
      if (attachment) prepare('attached', attachment);
    }} />
    {billingNotice && <div role="status" className={styles.billingNotice}>{billingNotice}</div>}
    <div className={styles.layout}>
      {ready ? <ObjectLayersReview key={id} projectName={project?.name} job={job} preview={preview} busy={busy}
        workspaceError={error}
        sourceUrl={currentSource?.url}
        editor={editor} call={call} onSaved={syncJob} onTool={openTool}
        artworkActions={artworkActions} onArtworkAction={chooseArtworkAction}
        sidebarOpen={sidebarOpen} onToggleSidebar={setSidebarOpen} onExport={onExport} /> : (
        <ObjectLayersCanvas key={id || 'opening'} projectName={project?.name} job={job}
          menuControls={<ObjectLayersMenus busy={busy} ready={false} onExport={onExport}
            artworkActions={artworkActions} onArtworkAction={chooseArtworkAction} />}
          sourceUrl={currentSource?.url}
          error={error || currentSource?.error || (!billingNotice ? generationError : '')}
          onRetry={error && (!id || statusErrorJob === id) ? retryLoading : undefined}
          generationControl={generationControl} generationLoading={generationLoading}
          opening={!error && !generationLoading && (busy || (id && !currentSource && 'Loading artwork'))}
          onChooseArtwork={project && !id && !project.sources.length ? () => file.current.click() : undefined} />
      )}
    </div>
  </main>;
}
