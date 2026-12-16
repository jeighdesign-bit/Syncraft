'use client';

import { reportCooldown, useRateCooldown } from '@/lib/useRateCooldown';
import { useImageZoom } from '@/lib/useImageZoom';
import CreditAmount from '@/components/CreditAmount';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import WorkspaceHeader from '@/components/WorkspaceHeader';
import GenerationLoading, { GenerationLogo } from '@/components/GenerationLoading';
import WorkspaceTabs from '@/components/WorkspaceTabs';
import Select from '@/components/Select';
import { toast } from '@/components/Toast';
import TopUpModal from '@/components/TopUpModal';
import { ArrowUp, ArrowUpRight, Crop, ImagePlus, Plus, Share2, Eye, Pencil, Layers3, History, WandSparkles, Scissors, Spline, Loader2, Check, X, FolderOpen, ChevronRight, TriangleAlert } from 'lucide-react';
import { createClient } from '@/utils/supabase/client';
import { fetchWithAuthRetry, uploadImageToStorage } from '@/utils/uploadClient';
import { LOGO_STYLES, LOGO_COST, LOGO_ACTIVE, LOGO_BATCH_LIMIT, logoOperationCost, groupLogoHistory } from '@/lib/logoStudio.mjs';
import { normalizeLogoDesignSettings } from '@/lib/logoDesignSettings.mjs';
import { STREETWEAR_STYLE, requiresLogoBrand, supportsLogoBrandOnly, isLogoStyleAvailable } from '@/lib/logoStyleCapabilities.mjs';
import { logoVariationSource } from '@/lib/logoVariations.mjs';
import { LOGO_STYLE_PREVIEWS } from '@/lib/logoStylePreviews.mjs';
import { restoreLogoStyleSelection, switchLogoStyleMode } from './styleSelection.mjs';
import LoginModal from '@/app/components/LoginModal';
import SectionBadge from '@/app/components/SectionBadge';
import SketchCanvas from './SketchCanvas';
import DownloadMenu from './DownloadMenu';
import DesignControls from './DesignControls';
import LogoReview from './LogoReview';
import PromptEnhancer from './PromptEnhancer';
import GenerationControls from './GenerationControls';
import StyleInspiration from './StyleInspiration';
import { logoGenerationOptionsFromDraft } from '@/lib/logoGenerationOptions.mjs';
import { logoReviewContext } from '@/lib/logoReview.mjs';
import { logoPromptEnhancementFromDraft } from '@/lib/logoPromptEnhancer.mjs';
import ColorControls from './ColorControls';
import ExamplePrompts from './ExamplePrompts';
import SourceCropModal from './SourceCropModal';
import ShareProjectModal from '@/app/workspace/[id]/components/ShareProjectModal';
import styles from './studio.module.css';

const modeItems = [{ id: 'text', name: 'Text', label: 'Text to Logo' }, { id: 'image', name: 'Image', label: 'Image to Logo' }, { id: 'sketch', name: 'Sketch', label: 'Sketch to Logo' }];
const examplesByMode = { text: [
  { title: 'Create a wordmark', category: 'Wordmark', style: 'wordmark', prompt: 'Custom lettering for a modern coffee brand, warm and confident, with clear letterforms that read well at small sizes', brand: 'Wildbrew' },
  { title: 'Design a mascot', category: 'Mascot', style: 'mascot', prompt: 'A friendly bear holding a coffee cup, with a bold silhouette and a playful expression', brand: 'Wildbrew' },
  { title: 'Explore a monogram', category: 'Monogram', style: 'monogram', prompt: 'Interlocking S and C initials with balanced negative space for a contemporary design studio', brand: 'Studio Collective' },
], image: [
  { title: 'Simplify the subject', category: 'Pictorial', style: 'pictorial', prompt: 'Keep the recognizable subject and its defining features, simplified into a clear logo silhouette.' },
  { title: 'Make a compact icon', category: 'Icon/Emoji', style: 'icon', prompt: 'Turn the subject into a friendly compact icon with bold shapes that stay clear at small sizes.' },
  { title: 'Give it an engraved look', category: 'Engraved', style: 'engraved', prompt: 'Keep the recognizable subject and add fine etched lines with a restrained single-ink look.' },
], sketch: [
  { title: 'Clean up the lines', category: 'Line art', style: 'line', prompt: 'Smooth the drawn lines while keeping the sketch silhouette, proportions, and arrangement.' },
  { title: 'Build a simple mark', category: 'Minimalist', style: 'minimalist', prompt: 'Refine the sketch into simple balanced shapes while preserving its recognizable form.' },
  { title: 'Make it a badge', category: 'Badge', style: 'badge', prompt: 'Keep the sketched subject recognizable inside a balanced badge with clear spacing.' },
] };
const displayOperation = { import: 'Imported artwork', generate: 'Original', variations: 'Variation', edit: 'AI edit', removeBg: 'Transparent', vectorize: 'Vector SVG' };
const displayStatus = { starting: 'Starting', queued: 'In queue', running: 'Creating', saving: 'Saving', refunding: 'Returning credits', failed: 'Failed' };

function StyleMark({ index = 0 }) {
  return <svg viewBox="0 0 48 48" fill="none" aria-hidden="true"><g stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
    {index === 0 ? <><path d="M10 33 24 9l14 24H10Z" /><path d="m17 33 7-12 7 12" /></>
      : index === 1 ? <><path d="M14 17c-7-9 4-13 7-5h6c3-8 14-4 7 5 5 18-25 18-20 0Z" /><path d="M20 23h.01M28 23h.01m-7 5c2 2 4 2 6 0" /></>
      : index === 2 ? <><path d="M14 18c0-14 20-14 20 0v11c0 14-20 14-20 0Z" /><path d="M19 20v3m10-3v3m-10 7c3 3 7 3 10 0M9 26l5 3m20-3 5 3" /></>
      : index === 3 ? <><path d="m24 6 15 6v14L24 42 9 26V12L24 6Z" /><path d="m17 26 7-11 7 11m-13 3h12" /></>
      : index === 4 ? <><path d="M30 12H20c-12 0-12 12 0 12h8c12 0 12 12 0 12H15" /><path d="M34 15c-17-14-24 25 0 17" /></>
      : index === 5 ? <><path d="m9 34 9-23 9 23m-15-8h12m8-16v24h10" /></>
      : index === 6 ? <><path d="M8 34c0-26 32-26 32 0H8Zm7-6c0-16 18-16 18 0H15Z" /><path d="M24 17v17" /></>
      : <><path d="m24 6 6 12 12 6-12 6-6 12-6-12-12-6 12-6 6-12Z" /><path d="m24 17 7 7-7 7-7-7 7-7Z" /></>}
  </g></svg>;
}

function LogoPreview({ source, label, previous, compare, background, children }) {
  const { handlers, imageStyle } = useImageZoom({ source });
  return (
    <div {...handlers} className={`${styles.preview} ${styles[background]} ${compare ? styles.comparison : ''}`}>
      {children}
      {compare && previous && <figure><img draggable={false} style={imageStyle} src={previous} alt="Previous logo version" /><figcaption>Before</figcaption></figure>}
      <figure><img draggable={false} style={imageStyle} src={source} alt={label} /><figcaption>{compare ? 'After' : ''}</figcaption></figure>
    </div>
  );
}

export default function LogoStudio({ projectId: initialId = null, initialExample = null }) {
  const router = useRouter();
  const [mobileInputsOpen, setMobileInputsOpen] = useState(false);
  const [showTopUp, setShowTopUp] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const closeShare = useCallback(() => setShowShare(false), []);
  const supabase = useMemo(() => createClient(), []);
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [showLogin, setShowLogin] = useState(false);
  const [credits, setCredits] = useState(null);
  const [project, setProject] = useState(null);
  const [projects, setProjects] = useState([]);
  const [projectLoading, setProjectLoading] = useState(Boolean(initialId));
  const [mode, setMode] = useState('text');
  const [sketchMode, setSketchMode] = useState('smart');
  const [brand, setBrand] = useState('');
  const [tagline, setTagline] = useState('');
  const [prompt, setPrompt] = useState('');
  const [promptEnhancement, setPromptEnhancement] = useState(null);
  const [enhancing, setEnhancing] = useState(false);
  const activePromptEnhancement = logoPromptEnhancementFromDraft(promptEnhancement, prompt);
  const [style, setStyle] = useState('minimalist');
  const [stylesByMode, setStylesByMode] = useState({});
  const [palette, setPalette] = useState([]);
  const [designSettingsByStyle, setDesignSettingsByStyle] = useState({});
  const designSettings = normalizeLogoDesignSettings(designSettingsByStyle[style], style, { strict: false, mode });
  const updateDesignSettings = next => setDesignSettingsByStyle(old => {
    const normalized = normalizeLogoDesignSettings(next, style, { strict: false, mode });
    const current = normalizeLogoDesignSettings(old[style], style, { strict: false, mode });
    const keys = Object.keys(normalized);
    if (keys.length === Object.keys(current).length && keys.every(key => normalized[key] === current[key])) return old;
    return { ...old, [style]: normalized };
  });
  const [count, setCount] = useState(1);
  const [generationOptions, setGenerationOptions] = useState({});
  const [styleReferenceFile, setStyleReferenceFile] = useState(null);
  const [styleReferenceMissing, setStyleReferenceMissing] = useState(false);
  const [source, setSource] = useState(null);
  const [sourceOriginal, setSourceOriginal] = useState(null);
  const [sourceCrop, setSourceCrop] = useState(null);
  const [showSourceCrop, setShowSourceCrop] = useState(false);
  const [sketch, setSketch] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [variationChoice, setVariationChoice] = useState(null);
  const [variationPanelSource, setVariationPanelSource] = useState(null);
  const variationRoot = useRef(null);
  const variationTrigger = useRef(null);
  const promptRef = useRef(null);
  const [background, setBackground] = useState('white');
  const [compare, setCompare] = useState(false);
  const [editPrompt, setEditPrompt] = useState('');
  const [editing, setEditing] = useState(false);
  const cooldown = useRateCooldown('logo');
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState('');
  const inputRef = useRef(null);
  const projectRef = useRef(null);
  const requestedPreviewId = useRef(null);
  const busyRef = useRef(false);
  const restored = useRef(false);
  const hadSavedDraft = useRef(false);
  const previousUserId = useRef(null);
  const draftKey = `syncraft-logo-draft:${initialId || 'new'}`;

  const acceptProject = useCallback(next => {
    // Ignore out-of-order snapshots from concurrent poll/submit responses.
    const old = projectRef.current;
    if (old?.id === next.id && (old.revision || 0) > (next.revision || 0)) return;
    projectRef.current = next; setProject(next);
    const first = [...next.jobs].reverse().find(job => job.status === 'succeeded');
    const requested = next.jobs.find(job => job.id === requestedPreviewId.current);
    if (requested && ['succeeded', 'failed'].includes(requested.status)) requestedPreviewId.current = null;
    // An empty ID means the user closed the preview; polling must keep it closed.
    // A newly requested result may reopen it when the queued job completes.
    setSelectedId(current => requested?.status === 'succeeded' ? requested.id : current ?? first?.id ?? null);
  }, []);
  const request = useCallback(async (url, options = {}) => {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) { setShowLogin(true); throw new Error('Sign in to save and create your logos.'); }
    const { response } = await fetchWithAuthRetry(url, { ...options, headers: { 'Content-Type': 'application/json' } }, token);
    const result = await response.json();
    if (options?.method === 'POST' && url === '/api/logo-studio') reportCooldown('logo', response, result);
    if (!response.ok) throw new Error(result.error || 'Something went wrong. Please try again.');
    return result;
  }, [supabase]);
  const refreshCredits = useCallback(async () => {
    const { data } = await supabase.auth.getUser();
    if (!data.user) return;
    const result = await supabase.from('profiles').select('credits').eq('id', data.user.id).single();
    if (result.data) setCredits(result.data.credits);
    window.dispatchEvent(new Event('syncraft:credits-updated'));
  }, [supabase]);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { setUser(data.session?.user || null); setAuthReady(true); });
    const { data } = supabase.auth.onAuthStateChange((_event, session) => { setUser(session?.user || null); setAuthReady(true); });
    return () => data.subscription.unsubscribe();
  }, [supabase]);
  useEffect(() => {
    try {
      const draft = initialExample ? {
        mode: 'text', brand: initialExample.brand || '', tagline: initialExample.tagline || '', prompt: initialExample.prompt,
        style: initialExample.style, designSettingsByStyle: { [initialExample.style]: initialExample.designSettings || {} },
        palette: initialExample.palette || [], generationOptions: initialExample.generationOptions || {},
      } : JSON.parse(sessionStorage.getItem(draftKey) || 'null');
      hadSavedDraft.current = Boolean(draft);
      setStyleReferenceFile(null);
      setGenerationOptions(draft?.generationOptions || {});
      setStyleReferenceMissing(Boolean(draft?.hadStyleInspiration));
      setPromptEnhancement(logoPromptEnhancementFromDraft(draft?.promptEnhancement, draft?.prompt));
      if (draft) { const selection = restoreLogoStyleSelection(draft); setMode(selection.mode); setStyle(selection.style); setStylesByMode(selection.stylesByMode); setSketchMode(draft.sketchMode === 'precise' ? 'precise' : 'smart'); setBrand(draft.brand || ''); setTagline(draft.tagline || ''); setPrompt(draft.prompt || ''); setPalette(draft.palette || []); setDesignSettingsByStyle(draft.designSettingsByStyle || {}); }
    } catch {}
    restored.current = true;
  }, [draftKey, initialExample]);
  useEffect(() => {
    if (restored.current && (!initialId || !projectLoading)) sessionStorage.setItem(draftKey, JSON.stringify({ mode, sketchMode, brand, tagline, prompt, promptEnhancement: logoPromptEnhancementFromDraft(promptEnhancement, prompt), style, stylesByMode, palette, designSettingsByStyle, generationOptions, hadStyleInspiration: Boolean(styleReferenceFile || styleReferenceMissing) }));
  }, [mode, sketchMode, brand, tagline, prompt, promptEnhancement, style, stylesByMode, palette, designSettingsByStyle, generationOptions, styleReferenceFile, styleReferenceMissing, draftKey, initialId, projectLoading]);
  useEffect(() => {
    if (!authReady) return;
    if (previousUserId.current !== (user?.id || null)) {
      previousUserId.current = user?.id || null;
      setShowShare(false);
      projectRef.current = null; setProject(null); setSelectedId(null); setProjects([]);
    }
    if (!user) { setProjectLoading(false); setCredits(null); return; }
    let cancelled = false;
    refreshCredits();
    request('/api/logo-studio').then(data => { if (!cancelled) setProjects(data.projects); }).catch(err => { if (!cancelled) setError(err.message); });
    if (initialId) {
      setProjectLoading(true);
      request(`/api/logo-studio?id=${initialId}`).then(data => {
        if (cancelled) return;
        acceptProject(data.project);
        if (!hadSavedDraft.current) {
          const latest = [...data.project.jobs].reverse().find(job => ['generate', 'variations', 'import'].includes(job.operation));
          const creationContext = latest ? logoReviewContext(latest, data.project.jobs) : null;
          setGenerationOptions(creationContext?.generationOptions || {});
          setPromptEnhancement(logoPromptEnhancementFromDraft(creationContext?.promptEnhancement, latest?.prompt));
          setStyleReferenceMissing(Boolean(creationContext?.hasStyleReference));
          if (latest) { const selection = restoreLogoStyleSelection(latest); setMode(selection.mode); setStyle(selection.style); setStylesByMode(selection.stylesByMode); setSketchMode(latest.sketchMode === 'precise' ? 'precise' : 'smart'); setBrand(latest.brand || ''); setTagline(latest.tagline || ''); setPrompt(latest.prompt || ''); setPalette(latest.palette || []); setDesignSettingsByStyle({ [latest.style]: normalizeLogoDesignSettings(latest.designSettings, latest.style, { strict: false, mode: latest.mode }) }); }
        }
        if (window.location.hash === '#vectorize') {
          const source = data.project.jobs.find(job => job.operation === 'import' && job.status === 'succeeded');
          if (source) { setMode(source.mode); setSelectedId(source.id); }
        }
      })
        .catch(err => { if (!cancelled) setError(err.message); }).finally(() => { if (!cancelled) setProjectLoading(false); });
    }
    return () => { cancelled = true; };
  }, [user?.id, authReady, initialId, request, acceptProject, refreshCredits]);

  useEffect(() => {
    if (!project?.id || !user) return;
    let stopped = false; let timer;
    const poll = async () => {
      const current = projectRef.current;
      const active = current.jobs.filter(job => LOGO_ACTIVE.includes(job.status));
      try {
        // A single job per request keeps finalization bounded and safe across tabs.
        if (active.length) {
          for (const job of active) {
            if (stopped) return;
            const data = await request(`/api/logo-studio?id=${current.id}&job=${job.id}`);
            if (!stopped) acceptProject(data.project);
          }
          if (!stopped) { setPollError(''); await refreshCredits(); }
        } else {
          const data = await request(`/api/logo-studio?id=${current.id}`);
          if (!stopped) { acceptProject(data.project); setPollError(''); }
        }
      } catch (err) { if (!stopped) setPollError('Connection interrupted. Your saved jobs will resume when the connection returns.'); }
      if (!stopped) timer = setTimeout(poll, 5000);
    };
    timer = setTimeout(poll, 2500);
    return () => { stopped = true; clearTimeout(timer); };
  }, [project?.id, user?.id, request, acceptProject, refreshCredits]);

  const jobs = project?.jobs || [];
  const generationUnitCost = logoOperationCost('generate', mode);
  const generationCount = Math.max(1, Math.min(count, LOGO_BATCH_LIMIT));
  const selected = jobs.find(job => job.id === selectedId && job.status === 'succeeded' && (job.mode || 'text') === mode);
  useEffect(() => {
    if (selected?.operation === 'import' && window.location.hash === '#vectorize') {
      document.getElementById('vectorize')?.focus();
    }
  }, [selected?.id, selected?.operation]);
  const variationSource = selected ? logoVariationSource(selected, jobs) : null;
  const variationStyle = selected && variationChoice?.sourceId === selected.id ? variationChoice.value : 'auto';
  const variationNeedsText = target => supportsLogoBrandOnly(target) ? !variationSource?.brand?.trim()
    : target === 'monogram' && !variationSource?.brand && !variationSource?.designSettings?.monogramLetters && variationSource?.style !== 'monogram';
  const visibleStyles = LOGO_STYLES.filter(item => isLogoStyleAvailable(item.id, mode));
  const variationStyles = LOGO_STYLES.filter(item => isLogoStyleAvailable(item.id, variationSource?.mode || 'text'));
  const parent = jobs.find(job => job.id === selected?.sourceId && job.status === 'succeeded');
  const hasActive = jobs.some(job => LOGO_ACTIVE.includes(job.status));
  const generating = busy || hasActive;
  const locked = generating || projectLoading;
  const showLogoPreview = Boolean(selected) && !locked;
  const projectAccess = project?.access || 'owner';
  const canEditProject = ['owner', 'edit'].includes(projectAccess);
  const isProjectOwner = projectAccess === 'owner';
  const inputLocked = locked || !canEditProject;
  const variationOpen = Boolean(selected && variationPanelSource === selected.id && !inputLocked);
  useEffect(() => { setVariationPanelSource(null); }, [selected?.id, mode]);
  useEffect(() => {
    if (!variationOpen) return;
    variationRoot.current?.querySelector('[aria-haspopup="listbox"]')?.focus();
    const dismiss = event => {
      if (!variationRoot.current?.contains(event.target)) setVariationPanelSource(null);
    };
    const escape = event => {
      if (event.key === 'Escape') { setVariationPanelSource(null); variationTrigger.current?.focus(); }
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); };
  }, [variationOpen]);
  const completed = jobs.filter(job => job.status === 'succeeded');
  const hasVectorExport = selected?.format === 'svg' || jobs.some(job => job.operation === 'vectorize' && job.sourceId === selected?.id && job.status === 'succeeded' && job.format === 'svg' && job.url);
  const needsBrandName = requiresLogoBrand(style) && !brand.trim();
  const optionalLetteringDirection = requiresLogoBrand(style) || style === 'wordmark' && Boolean(brand.trim());
  const missingBrandMessage = canEditProject && needsBrandName && !(editing && selected)
    ? `${LOGO_STYLES.find(item => item.id === style)?.name} needs a logo name. Add it in “Logo name · Required” above.` : '';
  const canGenerate = canEditProject && !showSourceCrop && isLogoStyleAvailable(style, mode) && !needsBrandName && (mode === 'text' ? !styleReferenceMissing && Boolean(prompt.trim() || supportsLogoBrandOnly(style) && brand.trim() || style === 'monogram' && designSettings.monogramLetters) : Boolean(mode === 'image' ? source : source || sketch));
  const imageSrc = url => `/api/proxy?url=${encodeURIComponent(url)}`;

  async function uploadSource() {
    let file = source;
    if (!file && mode === 'sketch' && sketch) {
      const blob = await (await fetch(sketch)).blob(); file = new File([blob], 'sketch.png', { type: 'image/png' });
    }
    if (!file) return null;
    const { data } = await supabase.auth.getSession();
    return uploadImageToStorage(file, { token: data.session?.access_token, fileName: `${crypto.randomUUID()}.${file.type.split('/')[1] === 'jpeg' ? 'jpg' : file.type.split('/')[1]}` });
  }
  async function run(operation = 'generate') {
    if (operation === 'generate' && mode === 'text' && enhancing) return;
    if (busyRef.current || locked) return;
    if (!canEditProject) { setError('This project is shared with view-only access.'); return; }
    if (!user) { setShowLogin(true); return; }
    const requiredCredits = logoOperationCost(operation, mode) * (['generate', 'variations'].includes(operation) ? generationCount : 1);
    if (credits != null && credits < requiredCredits) { setError(`You need ${requiredCredits} credits for this request. Choose fewer options or add credits from your Syncraft account.`); return; }
    busyRef.current = true; setBusy(true); setError(''); setCompare(false);
    try {
      const textOptions = operation === 'generate' && mode === 'text' ? logoGenerationOptionsFromDraft(generationOptions) : undefined;
      if (operation === 'generate' && mode === 'text' && styleReferenceMissing) throw new Error('Reattach the style image or choose Continue without inspiration.');
      let current = projectRef.current;
      if (!current) {
        if (initialId) throw new Error('This project could not be loaded. Open a new Logo Studio project.');
        current = (await request('/api/logo-studio', { method: 'POST', body: JSON.stringify({ action: 'create', name: brand || 'Untitled logo' }) })).project;
        acceptProject(current);
        // Keep the mounted form and sketch intact while giving the project a permanent URL.
        window.history.replaceState(null, '', `/logo-studio/${current.id}`);
      }
      const sourceUrl = operation === 'generate' && mode !== 'text' ? await uploadSource() : null;
      const total = ['generate', 'variations'].includes(operation) ? generationCount : 1;
      let lastSuccess = null;
      const errors = [];
      if (operation === 'generate' && mode === 'text') {
        let styleReferenceUrl;
        if (styleReferenceFile) {
          const { data } = await supabase.auth.getSession();
          styleReferenceUrl = await uploadImageToStorage(styleReferenceFile, { token: data.session?.access_token, fileName: `${crypto.randomUUID()}.${styleReferenceFile.type.split('/')[1] === 'jpeg' ? 'jpg' : styleReferenceFile.type.split('/')[1]}` });
        }
        const requestId = crypto.randomUUID();
        const result = await request('/api/logo-studio', { method: 'POST', body: JSON.stringify({
          action: 'generate-text-batch', projectId: current.id, requestId, operation, mode,
          count: generationCount, style, prompt, brand, tagline, palette, designSettings,
          ...(activePromptEnhancement ? { promptEnhancement: activePromptEnhancement } : {}),
          generationOptions: textOptions, ...(styleReferenceUrl ? { styleReferenceUrl } : {}),
        }) });
        acceptProject(result.project);
        const batchJobs = result.project.jobs.slice(-generationCount);
        requestedPreviewId.current = batchJobs.at(-1)?.id;
        for (const job of batchJobs) {
          if (job.status === 'failed') errors.push(job.error);
          if (job.status === 'succeeded') lastSuccess = job.id;
        }
      } else {
      for (let slot = 0; slot < total; slot++) {
        try {
          const requestId = crypto.randomUUID();
          requestedPreviewId.current = requestId;
          const result = await request('/api/logo-studio', { method: 'POST', body: JSON.stringify({
            projectId: current.id, requestId, operation, mode, ...(operation === 'generate' && mode === 'sketch' ? { sketchMode } : {}),
            style: operation === 'generate' ? style : selected.style,
            prompt: operation === 'edit' ? editPrompt : operation === 'generate' ? prompt : selected.prompt,
            brand: operation === 'generate' ? brand : selected.brand,
            tagline: operation === 'generate' ? tagline : selected.tagline,
            palette: operation === 'generate' ? palette : selected.palette,
            designSettings: operation === 'generate' ? designSettings : {},
            ...(operation === 'variations' ? { variationStyle } : {}),
            ...(operation === 'generate' ? { sourceUrl } : { sourceId: selected.id }),
          }) });
          acceptProject(result.project);
          const newest = result.project.jobs.at(-1);
          if (newest?.status === 'failed') errors.push(newest.error);
          if (newest?.status === 'succeeded') lastSuccess = newest.id;
        } catch (err) { errors.push(err.message); break; }
      }
      }
      if (lastSuccess) setSelectedId(lastSuccess);
      if (errors.length) setError([...new Set(errors)].join(' '));
      else if (operation === 'vectorize') toast.success('SVG saved. Select Download to export it.');
      else toast.info('Request saved. You can leave and reopen this project.');
      setEditing(false); await refreshCredits();
    } catch (err) { setError(err.message); }
    finally { busyRef.current = false; setBusy(false); }
  }
  async function download(format) {
    if (!selected || downloading) return;
    setDownloading(true); setError('');
    try {
      const { data } = await supabase.auth.getSession();
      if (!data.session?.access_token) { setShowLogin(true); return; }
      const { response } = await fetchWithAuthRetry('/api/logo-studio/export', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: project.id, jobId: selected.id, format }),
      }, data.session.access_token);
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || 'Download failed. Please try again.');
      }
      const blob = await response.blob(); const url = URL.createObjectURL(blob);
      const name = response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1];
      const link = document.createElement('a'); link.href = url; link.download = name || `logo-${selected.id.slice(0, 6)}.${format}`;
      link.click(); setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) { setError(err.message); } finally { setDownloading(false); }
  }
  const [sourcePreview, setSourcePreview] = useState(null);
  const currentReference = mode !== 'text' && source && sourcePreview?.file === source ? sourcePreview.url : null;
  const latestGeneration = [...jobs].reverse().find(job => job.mode === mode && ['generate', 'variations'].includes(job.operation));
  const failedGeneration = !locked && latestGeneration?.status === 'failed' ? latestGeneration : null;
  useEffect(() => {
    if (!source) { setSourcePreview(null); return; }
    const url = URL.createObjectURL(source);
    setSourcePreview({ file: source, url });
    return () => URL.revokeObjectURL(url);
  }, [source]);
  function pickSource(file) {
    if (!file || inputLocked) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 4 * 1024 * 1024) { setError('Upload a PNG, JPG or WebP up to 4 MB.'); return; }
    setSource(file); setSourceOriginal(file); setSourceCrop(null); setShowSourceCrop(mode !== 'sketch'); setSketch(null); setError('');
    if (mode === 'text') switchModeStyle('image');
  }
  function clearSource() {
    setSource(null); setSourceOriginal(null); setSourceCrop(null); setShowSourceCrop(false);
  }
  function pickStyleReference(file) {
    if (inputLocked) return;
    if (file && (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 4 * 1024 * 1024)) { setError('Use a PNG, JPG or WebP style image up to 4 MB.'); return; }
    setStyleReferenceFile(file); setStyleReferenceMissing(false); setError('');
  }
  function restoreSource() {
    if (sourceOriginal) setSource(sourceOriginal);
    setSourceCrop(null); setShowSourceCrop(false);
  }
  function changeMode(next) {
    if (next === mode) return;
    requestedPreviewId.current = null;
    switchModeStyle(next); clearSource(); setSketch(null);
    setSelectedId(''); setCompare(false); setEditing(false); setEditPrompt('');
  }
  function selectSavedLogo(job) {
    if ((job.mode || 'text') !== mode) changeMode(job.mode || 'text');
    requestedPreviewId.current = null; setSelectedId(job.id); setCompare(false); setEditing(false);
  }
  function reuseSavedBrief(context) {
    changeMode('text'); selectStyle(context.style, 'text');
    setPrompt(context.prompt); setBrand(context.brand); setTagline(context.tagline); setPalette(context.palette);
    setPromptEnhancement(logoPromptEnhancementFromDraft(context.promptEnhancement, context.prompt));
    setDesignSettingsByStyle(old => ({ ...old, [context.style]: context.designSettings }));
    setGenerationOptions(context.generationOptions || {});
    setStyleReferenceFile(null); setStyleReferenceMissing(Boolean(context.hasStyleReference));
    clearSource(); setSketch(null); setEditing(false); setCompare(false); setError('');
    promptRef.current?.focus();
    toast.info(context.hasStyleReference ? 'Brief restored. Reattach the original style image before generating.' : 'Saved brief and settings restored. Generate when you are ready.');
  }
  function switchModeStyle(next) {
    const selection = switchLogoStyleMode({ mode, style, stylesByMode }, next);
    setMode(selection.mode); setStyle(selection.style); setStylesByMode(selection.stylesByMode);
  }
  function selectStyle(next, targetMode = mode) {
    const selection = restoreLogoStyleSelection({ mode: targetMode, style: next, stylesByMode });
    setStyle(selection.style); setStylesByMode(selection.stylesByMode);
  }

  return <main className={styles.studio}>
    <WorkspaceHeader
      title="LOGO STUDIO"
      eyebrow="AI LOGO CREATION"
      user={user}
      credits={credits}
      onHome={() => router.push('/workspace')}
      onOpenTopUp={() => setShowTopUp(true)}
      onSignOut={async () => { await supabase.auth.signOut(); router.push('/'); }}
      onSignIn={() => setShowLogin(true)}
      actions={<>
        <button type="button" className={styles.newProjectButton} title="Start a new logo project" onClick={() => { try { sessionStorage.removeItem('syncraft-logo-draft:new'); } catch {} window.location.assign('/logo-studio'); }}><span className={styles.newProjectIcon}><Plus size={14} strokeWidth={1.8} aria-hidden="true" /></span><span>New project</span></button>
        {isProjectOwner ? <button type="button" className="workspace-share-button" disabled={!project?.id || projectLoading} title={project?.id ? 'Share this logo project' : 'Create a logo project before sharing'} onClick={() => setShowShare(true)}><Share2 size={14} aria-hidden="true" /><span>Share</span></button>
          : <span className="workspace-access-badge">{canEditProject ? <Pencil size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}<span>{canEditProject ? 'Can edit' : 'View only'}</span></span>}
      </>}
    />
    <input ref={inputRef} type="file" accept="image/png,image/jpeg,image/webp" aria-label="Upload a logo reference" disabled={inputLocked} hidden onChange={event => { pickSource(event.target.files?.[0]); event.target.value = ''; }} />
    <button type="button" className={styles.mobileInputsToggle} aria-expanded={mobileInputsOpen} aria-controls="logo-studio-inputs" onClick={() => setMobileInputsOpen(value => !value)}>{mobileInputsOpen ? 'Close style & inputs' : 'Style, reference & brand inputs'}<ChevronRight size={16} aria-hidden="true" /></button>
    <div className={styles.workbench}>
      <aside id="logo-studio-inputs" className={styles.controls} data-mobile-open={mobileInputsOpen} aria-label="Logo styles and inputs">
        <div className={styles.intro}><span className={styles.eyebrow}>FROM AN IDEA TO AN IDENTITY</span><h2>Make your mark<span>.</span></h2></div>
        <section className={styles.sidebarSection} aria-label="Style categories">
          <div className={styles.sectionLabel}>Style categories <span>{visibleStyles.length} styles</span></div>
          <div className={styles.styleGrid}>
            {visibleStyles.map(item => (
              <button
                key={item.id}
                type="button"
                disabled={inputLocked}
                aria-pressed={style === item.id}
                title={item.id === STREETWEAR_STYLE ? 'Dense custom letters, sculpted arches, sharp swashes and graphic 3D shading. Text to Logo: enter your name and choose controls; extra direction is optional.' : undefined}
                className={style === item.id ? styles.styleSelected : ''}
                onClick={() => selectStyle(item.id)}
              >
                <img
                  className={styles.stylePreview}
                  src={LOGO_STYLE_PREVIEWS[item.id]}
                  alt=""
                  width={48}
                  height={48}
                  decoding="async"
                  draggable={false}
                />
                <span>{item.name}</span>
                {item.id === STREETWEAR_STYLE && (
                  <SectionBadge className={styles.styleNewBadge}>NEW</SectionBadge>
                )}
                {style === item.id && <Check className={styles.styleCheck} size={11} />}
              </button>
            ))}
          </div>
        </section>
        {mode === 'text' && !(editing && selected) && <StyleInspiration file={styleReferenceFile} missing={styleReferenceMissing} onFile={pickStyleReference} match={generationOptions.styleMatch} onMatch={styleMatch => setGenerationOptions(old => ({ ...old, styleMatch }))} disabled={inputLocked} />}
        <section className={styles.sidebarSection} aria-label="Input image or sketch">
          <div className={styles.sectionLabel}>{mode === 'text' ? 'Your brief' : mode === 'image' ? 'Reference image' : 'Your sketch'}</div>
          <div id="logo-input-panel" role="tabpanel" aria-labelledby={`logo-tab-${mode}`}>
          {mode === 'sketch' && !source && <SketchCanvas onChange={setSketch} disabled={inputLocked} />}
          {mode !== 'text' && <div className={styles.upload}>
            {source && sourcePreview?.file === source ? <div className={styles.sourcePreview}><img src={sourcePreview.url} alt="Your source image" /><button disabled={inputLocked} aria-label="Remove source image" onClick={clearSource}><X size={15} /></button><span>{source.name}</span>{mode === 'image' && <div className={styles.sourceActions}><button type="button" disabled={inputLocked} onClick={() => setShowSourceCrop(true)}><Crop size={13} aria-hidden="true" />{sourceCrop ? 'Adjust crop' : 'Crop image'}</button>{sourceCrop && <button type="button" disabled={inputLocked} onClick={restoreSource}>Reset</button>}</div>}</div>
              : <button className={styles.uploadButton} disabled={inputLocked} onClick={() => inputRef.current?.click()}><ImagePlus size={22} /><strong>{mode === 'sketch' ? 'Or upload a sketch' : 'Upload your image'}</strong><span>PNG, JPG, WebP · up to 4 MB</span></button>}
          </div>}
            {mode === 'text' && <p className={styles.hint}>{style === 'wordmark' ? 'Describe your wordmark in the prompt panel below. A separate brand name is optional.' : requiresLogoBrand(style) ? 'Enter the exact words for your logo. Add optional lettering direction below the canvas.' : 'Describe your logo in the prompt panel below the canvas.'}</p>}
            {mode === 'image' && <p className={styles.hint}>Your image and selected style are enough to generate. Add a direction below only if you want to guide colors, expression, or details.</p>}
          </div>
        </section>
        <section className={styles.sidebarSection} aria-label="Brand settings">
          <label className={styles.field}>Brand name <span>{requiresLogoBrand(style) ? `Required for ${LOGO_STYLES.find(item => item.id === style)?.name}` : 'Optional'}</span><input value={brand} maxLength={100} disabled={inputLocked} required={requiresLogoBrand(style)} placeholder={requiresLogoBrand(style) ? 'Exact words for your logo' : "What's your brand called?"} onChange={event => setBrand(event.target.value)} /></label>
          <details className={styles.details}><summary>Tagline & brand colors <Plus size={13} /></summary><label className={styles.field}>Tagline <input value={tagline} disabled={inputLocked} maxLength={160} placeholder="A few words to go with it" onChange={event => setTagline(event.target.value)} /></label><div className={styles.paletteLabel}>Palette <span>Optional · AI colors are approximate</span></div><div className={styles.colors}>{palette.map((color, index) => <div key={index} className={styles.color}><input type="color" value={color} disabled={inputLocked} aria-label={`Brand color ${index + 1}`} onChange={event => setPalette(palette.map((old, n) => n === index ? event.target.value : old))} /><button disabled={inputLocked} aria-label={`Remove color ${index + 1}`} onClick={() => setPalette(palette.filter((_, n) => n !== index))}><X size={11} /></button></div>)}{palette.length < 3 && <button disabled={inputLocked} onClick={() => setPalette([...palette, '#b8a7ff'])}><Plus size={15} /> Add color</button>}</div></details>
        </section>
        {projects.length > 0 && <div className={styles.projectList}><div className={styles.sectionLabel}><span><FolderOpen size={14} /> Your logo projects</span><small>Files expire after 3 days. Download your favorites.</small></div><div className={styles.projectItems}>{projects.map(item => <Link key={item.id} href={`/logo-studio/${item.id}`} title={item.name}><span>{item.name}</span><ArrowUpRight size={13} aria-hidden="true" /></Link>)}</div></div>}
        <footer className={styles.footer}><span><Spline size={13} /> From first concept to SVG.</span><span>Review spelling and fine details before using your logo.</span></footer>
      </aside>

      <section className={styles.canvasColumn} aria-label="Logo workspace">
        <div className={styles.canvasViewport}>
        <div className={styles.canvasTop}>
          <div className={styles.canvasProject}><span className={styles.eyebrow}>YOUR WORKSPACE</span><h2 title={project?.name || 'A fresh start.'}>{project?.name || 'A fresh start.'}</h2></div>
          <WorkspaceTabs items={modeItems} value={mode} disabled={inputLocked} label="Logo creation mode" idPrefix="logo-tab" controlsId="logo-input-panel" className={styles.canvasModes}
            onChange={changeMode} />
          <ExamplePrompts disabled={inputLocked} onSelect={example => { changeMode('text'); setSelectedId(''); setEditing(false); setCompare(false); selectStyle(example.style, 'text'); setPrompt(example.prompt); setPromptEnhancement(null); setBrand(example.brand); setTagline(example.tagline || ''); setPalette([...(example.palette || [])]); setDesignSettingsByStyle(old => ({ ...old, [example.style]: example.designSettings || {} })); setGenerationOptions({ ...(example.generationOptions || {}) }); setStyleReferenceFile(null); setStyleReferenceMissing(false); clearSource(); setSketch(null); promptRef.current?.focus(); if (example.sourceModel === 'nano-banana-2.1') toast.info('Nano Banana 2.1 preview loaded. Generation uses the current Studio model.'); }} />
        </div>
        <div className={styles.canvasFeedback}>
          {(error || pollError) && <div role="alert" className={styles.error}><TriangleAlert size={16} /><span>{error || pollError}</span><button aria-label="Dismiss message" onClick={() => { setError(''); setPollError(''); }}><X size={15} /></button></div>}
        </div>
        {!showLogoPreview && <div className={styles.previewToolbar} aria-hidden="true" />}
        {projectLoading ? <div className={styles.previewStage}><div className={`${styles.empty} ${styles.emptyCanvas}`}><Loader2 className={styles.spin} size={30} /><h2>Opening your workspace…</h2></div></div>
          : generating ? <div className={`${styles.previewStage} ${styles.emptyStage}`}><div className={`${styles.empty} ${styles.emptyCanvas} ${styles.generatingCanvas}`}><GenerationLoading label="Generating your logo" /></div></div>
          : selected ? <>
            <div className={styles.previewToolbar}><span>{displayOperation[selected.operation]} <b>{selected.format.toUpperCase()}</b><b>Saved style: {LOGO_STYLES.find(item => item.id === variationSource?.style)?.name || 'Original'}</b></span><div>{parent && <button aria-pressed={compare} onClick={() => setCompare(!compare)}><Layers3 size={13} /> Compare</button>}<div className={styles.backgroundChoices} aria-label="Preview background">{['white', 'dark', 'checker'].map(value => <button key={value} aria-label={`${value} preview background`} aria-pressed={background === value} className={styles[value]} onClick={() => setBackground(value)} />)}</div></div></div>
            <div className={styles.previewStage}>
            <LogoPreview key={selected.id} source={imageSrc(selected.url)} label={`${brand || project.name} logo, ${displayOperation[selected.operation]}`}
              previous={parent && imageSrc(parent.url)} compare={compare} background={background}>
              <button type="button" className={styles.closePreview} disabled={locked} aria-label="Close logo preview" title="Close preview and create another logo"
                onClick={() => { requestedPreviewId.current = null; setSelectedId(''); setCompare(false); setEditing(false); setPrompt(''); setEditPrompt(''); promptRef.current?.focus(); }}><X size={18} aria-hidden="true" /></button>
            </LogoPreview>
            </div>
            <div className={styles.actions}>
              <LogoReview selected={selected} jobs={jobs} imageSrc={imageSrc} onSelect={selectSavedLogo} onReuse={reuseSavedBrief} disabled={locked} canReuse={canEditProject} />
              <button disabled={inputLocked} onClick={() => { setEditing(!editing); setCompare(false); }}><WandSparkles size={15} /> AI edit <small><CreditAmount amount={LOGO_COST.edit} unit="" /></small></button>
              <div className={styles.variationAction} ref={variationRoot} onBlur={event => {
                if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setVariationPanelSource(null);
              }}>
              <button type="button" ref={variationTrigger} disabled={inputLocked} aria-haspopup="dialog" aria-expanded={variationOpen}
                aria-controls={variationOpen ? 'logo-variation-options' : undefined} onClick={() => setVariationPanelSource(variationOpen ? null : selected.id)}>
                <Layers3 size={15} /> Variations <small><CreditAmount amount={LOGO_COST.variations * generationCount} unit="" /></small>
              </button>
              {variationOpen && <div id="logo-variation-options" className={styles.variationPopover} role="dialog" aria-label="Create logo variations">
              <div className={styles.variationHeading}><label htmlFor="variation-style">Variation style</label><button type="button" aria-label="Close variation options" onClick={() => { setVariationPanelSource(null); variationTrigger.current?.focus(); }}><X size={14} aria-hidden="true" /></button></div>
              <p className={styles.variationHint}>Uses this saved logo, not changes in the prompt below. Auto keeps its style and finish.</p>
              <div className={styles.variationControls}>
              <Select id="variation-style" aria-label="Variation style" menuPlacement="top" disabled={inputLocked} value={variationStyle}
                onChange={event => setVariationChoice({ sourceId: selected.id, value: event.target.value })}>
                <option value="auto" title="Match the original logo’s style">Auto</option>
                {variationStyles.map(item => <option key={item.id} value={item.id}
                  disabled={variationNeedsText(item.id)}>
                  {item.name}{variationNeedsText(item.id) ? ' — needs saved brand text' : ''}
                </option>)}
              </Select>
              <button type="button" className={styles.variationProceed} aria-label={`Create ${generationCount === 1 ? 'variation' : `${generationCount} variations`} for ${LOGO_COST.variations * generationCount} credits`} disabled={inputLocked} onClick={() => { setVariationPanelSource(null); variationTrigger.current?.focus(); run('variations'); }}>
                Create{generationCount > 1 ? ` ${generationCount}` : ''} <small><CreditAmount amount={LOGO_COST.variations * generationCount} unit="" /></small>
              </button>
              </div>
              </div>}
              </div>
              <button disabled={inputLocked || selected.operation === 'removeBg'} onClick={() => run('removeBg')}><Scissors size={15} /> Remove BG <small><CreditAmount amount={LOGO_COST.removeBg} unit="" /></small></button>
              <button id="vectorize" disabled={inputLocked || hasVectorExport} onClick={() => run('vectorize')}><Spline size={15} /> Vectorize <small><CreditAmount amount={LOGO_COST.vectorize} unit="" /></small></button>
              <DownloadMenu downloading={downloading} hasVector={hasVectorExport} onDownload={download} />
            </div>
          </> : <div className={`${styles.previewStage} ${styles.emptyStage}`}>
          <div className={`${styles.empty} ${styles.emptyCanvas}`} role="region" aria-label="Logo canvas">
            {currentReference && <img className={styles.emptyReference} src={currentReference} alt="Reference image for your logo" />}
            {failedGeneration ? !currentReference && <TriangleAlert className={styles.emptyIcon} size={28} strokeWidth={1.4} aria-hidden="true" />
              : !currentReference && <Spline className={styles.emptyIcon} size={28} strokeWidth={1.4} aria-hidden="true" />}
            <h2>{failedGeneration ? 'Your logo could not be generated' : currentReference ? 'Your reference is ready' : mode === 'text' && missingBrandMessage ? 'Add your logo name' : 'Your logo starts here'}</h2>
            {failedGeneration ? <p className={styles.emptyFailure} role="alert">{failedGeneration.error || 'This request could not be completed. Check the failed version in History for details.'}</p>
              : <p>{currentReference ? 'Choose your style and settings, then generate your logo.' : mode === 'image' ? 'Add a reference image to get started.' : mode === 'sketch' ? 'Add a sketch to get started.' : missingBrandMessage ? 'Use “Logo name · Required” below to enter the exact words for your logo.' : supportsLogoBrandOnly(style) && brand.trim() ? 'Your logo name is ready. Add optional lettering direction or generate.' : style === 'wordmark' ? 'Describe your wordmark below, or enter a logo name.' : 'Describe your idea below to get started.'}</p>}
          </div>
          </div>}

        {!showLogoPreview && <div className={`${styles.actions} ${styles.canvasIdleActions}`}>
          {!completed.length && !editing && <div className={styles.examples}><span className={styles.sectionLabel}>Try:</span><div>{examplesByMode[mode].map(example => <button key={example.style} disabled={inputLocked} title={example.title} aria-label={`${example.category}: ${example.title}`} onClick={() => { setPrompt(example.prompt); selectStyle(example.style); if (example.brand !== undefined) setBrand(example.brand); promptRef.current?.focus(); }}><span className={styles.exampleIcon} aria-hidden="true"><StyleMark index={LOGO_STYLES.findIndex(item => item.id === example.style)} /></span><span>{example.category}</span></button>)}</div></div>}
        </div>}
        </div>
        <div className={styles.promptDock} aria-label="Prompt panel">
          <form className={styles.composer} aria-label={editing && selected ? 'Edit logo' : 'Create a logo'} onSubmit={event => { event.preventDefault(); if (editing && selected ? editPrompt.trim() : canGenerate) run(editing && selected ? 'edit' : 'generate'); }}>
            <div className={styles.promptInput}>
              <label className={styles.promptLabel} htmlFor="logo-prompt">{editing && selected ? 'What would you like to change?' : mode === 'image' ? 'Optional image direction' : optionalLetteringDirection ? 'Optional lettering direction' : 'Your idea'}</label>
              <textarea ref={promptRef} id="logo-prompt" aria-describedby="logo-prompt-cost" value={editing && selected ? editPrompt : prompt} maxLength={1800} disabled={inputLocked}
                placeholder={editing && selected ? 'Describe what to change. We’ll keep your original version.' : style === STREETWEAR_STYLE ? 'Optional: e.g. Arched Gothic letters, gold bevels and layered outlines…' : optionalLetteringDirection ? 'Optional: e.g. Bold lettering, red and black…' : style === 'wordmark' ? 'e.g. The word HOUSE built from simple geometric shapes…' : mode === 'text' ? 'e.g. A coffee cup with mountain peaks…' : mode === 'image' ? `Optional: guide the ${LOGO_STYLES.find(item => item.id === style)?.name || 'selected'} style, e.g. navy and orange, confident expression…` : 'Optional: e.g. Navy and orange, fierce expression…'}
                onChange={event => { if (editing && selected) setEditPrompt(event.target.value); else { setPrompt(event.target.value); setPromptEnhancement(null); } }} rows={3} />
              <div className={styles.promptDesignControls}>
                {!(editing && selected) && <DesignControls mode={mode} style={style} styleName={LOGO_STYLES.find(item => item.id === style)?.name} settings={designSettings} onChange={updateDesignSettings} brand={brand} onBrandChange={setBrand} tagline={tagline} onTaglineChange={setTagline} disabled={inputLocked} />}
              </div>
              {mode === 'text' && !(editing && selected) && <GenerationControls value={generationOptions} onChange={setGenerationOptions} disabled={inputLocked} />}
              {mode === 'text' && styleReferenceMissing && !(editing && selected) && <p className={styles.billingNote} role="status">Reattach your style image in Style inspiration, or continue without it.</p>}
              <div className={styles.promptToolbar}>
                <div className={styles.promptTools}>
                  {mode === 'text' && !(editing && selected) && <PromptEnhancer prompt={prompt} style={style} designSettings={designSettings} palette={palette} brand={brand} tagline={tagline} projectId={project?.id} enhancement={activePromptEnhancement} request={request} disabled={inputLocked}
                    onApply={next => { setPrompt(next.enhancedPrompt); setPromptEnhancement(next); }} onUndo={previous => { setPrompt(previous.prompt); setPromptEnhancement(previous.enhancement); }} onLoadingChange={setEnhancing} />}
                  {editing && selected ? <button type="button" className={styles.promptChip} onClick={() => setEditing(false)}><X size={13} /> Cancel edit</button>
                    : <><button type="button" className={styles.attachButton} disabled={inputLocked} aria-label="Attach a reference image" title="Attach a reference image" onClick={() => inputRef.current?.click()}><Plus size={17} /></button><span className={styles.promptMode}>{source ? source.name : `${modeItems.find(item => item.id === mode)?.name} to logo`}</span>{mode === 'sketch' && <div className={styles.sketchModePicker} role="group" aria-label="How closely to follow your sketch">{[['smart', 'Smart', 'Polish the idea in your sketch'], ['precise', 'Precise', 'Keep the sketch layout closer']].map(([value, label, title]) => <button key={value} type="button" disabled={inputLocked} aria-pressed={sketchMode === value} title={title} onClick={() => setSketchMode(value)}>{label}</button>)}</div>}</>}
                </div>
                <div className={styles.composerActions}>
                  {!(editing && selected) && <ColorControls settings={designSettings} onChange={updateDesignSettings} disabled={inputLocked} />}
                  {!(editing && selected) && <div className={styles.promptOptions} role="group" aria-label="Number of logo options"><span>Options</span>{Array.from({ length: LOGO_BATCH_LIMIT }, (_, index) => index + 1).map(number => <button type="button" key={number} disabled={inputLocked} aria-pressed={generationCount === number} onClick={() => setCount(number)}>{number}</button>)}</div>}
                  {editing && selected && <span className={styles.promptMode}>Original preserved</span>}
                  <span className={styles.promptCost} aria-live="polite" aria-atomic="true">{generating ? 'Generating' : <CreditAmount amount={editing && selected ? LOGO_COST.edit : generationUnitCost * generationCount} unit="" />}</span>
                  <button className={styles.generate} disabled={cooldown > 0 || inputLocked || enhancing || (editing && selected ? !editPrompt.trim() : !canGenerate) || !authReady} type="submit"
                    aria-label={!canEditProject ? 'View-only project' : generating ? 'Generating' : projectLoading ? 'Loading project' : editing && selected ? 'Apply edit' : `Generate ${generationCount} ${generationCount === 1 ? 'logo' : 'logos'}`}
                    title={!canEditProject ? 'View-only project' : generating ? 'Generating' : projectLoading ? 'Loading project' : editing && selected ? 'Apply edit' : missingBrandMessage || `Generate ${generationCount} ${generationCount === 1 ? 'logo' : 'logos'}`} aria-busy={generating} aria-describedby={generating ? undefined : missingBrandMessage ? 'logo-generation-requirement logo-prompt-cost' : 'logo-prompt-cost'}>
                    {generating ? <GenerationLogo size={24} /> : cooldown ? `${cooldown}s` : <ArrowUp size={20} strokeWidth={1.8} aria-hidden="true" />}
                  </button>
                </div>
              </div>
            </div>
            {missingBrandMessage && <p className={styles.requirementHint} id="logo-generation-requirement" role="status">{missingBrandMessage}</p>}
            <p className={styles.billingNote} id="logo-prompt-cost">{!canEditProject ? 'View-only access · You can preview and download saved logos.' : <><CreditAmount amount={editing && selected ? LOGO_COST.edit : generationUnitCost * generationCount} /> · {projectAccess === 'edit' ? 'Uses your credits. ' : ''}Failed outputs are refunded.</>}</p>
          </form>
        </div>
      </section>
      <aside className={styles.historyRail} aria-label="Logo version history">
        <div className={styles.history}>
          <div className={styles.historyHeading}><h2><History size={15} aria-hidden="true" /> History</h2><span className={styles.historyCount} aria-label={`${completed.length} saved versions`}>{completed.length}</span></div>
          <p className={styles.historyHint}>Up to {LOGO_BATCH_LIMIT} logos per batch · Create more variations anytime.</p>
          {jobs.length ? <><div className={styles.historyGrid}>{groupLogoHistory(jobs).flatMap((group, groupIndex) => [
            ...(groupIndex ? [<hr key={`divider-${group.id}`} className={styles.historyGroupDivider} aria-label="Separate logo" />] : []),
            ...group.jobs.map(job => <button key={job.id} disabled={job.status !== 'succeeded'} aria-pressed={selected?.id === job.id} className={selected?.id === job.id ? styles.historySelected : ''} onClick={() => { if ((job.mode || 'text') !== mode) changeMode(job.mode || 'text'); requestedPreviewId.current = null; setSelectedId(job.id); setCompare(false); setEditing(false); }} aria-label={`Version ${jobs.indexOf(job) + 1}, ${displayOperation[job.operation]}, ${job.status}`} title={job.error || job.prompt}>
            <div className={`${styles.historyThumb} ${!job.url ? styles.historyPending : ''}`}>{job.url ? <img src={imageSrc(job.url)} alt="" loading="lazy" /> : job.status === 'failed' ? <TriangleAlert size={20} /> : <Loader2 className={styles.spin} size={20} />}{selected?.id === job.id && <span className={styles.historyCheck}><Check size={12} aria-hidden="true" /></span>}</div>
            <span className={styles.historyTitle}>{displayOperation[job.operation]}</span><small>{job.status === 'succeeded' ? `V${jobs.indexOf(job) + 1} · ${job.format.toUpperCase()}` : displayStatus[job.status]}</small>{job.error && <p>{job.error}</p>}
          </button>)])}</div><p className={styles.historyHint}>Select a version to preview.</p><hr className={styles.historyDivider} /></>
            : <div className={styles.historyEmpty}><div className={styles.historyEmptyIcon} aria-hidden="true"><Layers3 size={24} strokeWidth={1.5} /></div><h3>No versions yet</h3><p>Your logos will appear here after generation.</p></div>}
        </div>
      </aside>
    </div>
    {showSourceCrop && mode === 'image' && source && !inputLocked && <SourceCropModal file={sourceOriginal || source} initialCrop={sourceCrop} onClose={() => setShowSourceCrop(false)} onFullImage={restoreSource} onApply={(file, crop) => { setSourceOriginal(sourceOriginal || source); setSource(file); setSourceCrop(crop); setShowSourceCrop(false); }} />}
    <TopUpModal show={showTopUp} user={user} supabase={supabase} onClose={() => { setShowTopUp(false); refreshCredits(); }} />
    {project && isProjectOwner && <ShareProjectModal show={showShare} project={project} user={user} supabase={supabase} onClose={closeShare} />}
    <LoginModal show={showLogin} onClose={() => setShowLogin(false)} supabase={supabase} />
  </main>;
}
