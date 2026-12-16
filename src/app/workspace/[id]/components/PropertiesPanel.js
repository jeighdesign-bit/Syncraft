"use client";

import { useRateCooldown } from '@/lib/useRateCooldown';
import { memo, useRef, useState } from "react";
import { Download, Columns2, FolderDown, Loader2, X, ImageMinus, Eraser, Scissors, Expand, WandSparkles, ArrowUp } from "lucide-react";
import Select from '@/components/Select';
import AdobeAppIcon from '@/components/AdobeAppIcon';
import { GenerationLogo } from '@/components/GenerationLoading';
import ObjectLayersAction from './ObjectLayersAction';
import ExtractionGenerationSettings from './ExtractionGenerationSettings';
import { useExtractionModels } from '../hooks/useExtractionModels';
import styles from './PropertiesPanel.module.css';
import { CREDIT_COST } from "@/lib/pricing";
import CreditAmount from '@/components/CreditAmount';
import { DEFAULT_EXTRACTION_RESOLUTION, EXTRACTION_RESOLUTIONS, extractionCredits, extractionDisplayName, supportsExtractionResolution } from '@/lib/extractionResolution.mjs';
import { canResumeTraceUpscale } from "@/lib/traceRequestPolicy.mjs";
import { hasPreparedSource } from "@/lib/workspaceSource.mjs";
import { REFERENCE_CATEGORIES, normalizeReferenceCategory } from "@/lib/referenceCategories.mjs";
import { UNIVERSAL_AVAILABLE, UNIVERSAL_UNAVAILABLE_MESSAGE, isUniversalTraceType } from "@/lib/universalAvailability.mjs";
import { artworkCutout, finalArtworkRaster } from '@/lib/artworkExport.mjs';

const EXTRACTION_MODELS = [
  { value: 'nano-banana', name: 'Syncraft Lyra', shortName: 'Lyra', badge: 'Default', detail: '1K / 2K / 4K' },
  { value: 'openai', name: 'Syncraft Vela', shortName: 'Vela', badge: 'NEW', detail: '1K / 2K / 4K · High quality' },
];

// ─── Design tokens ─────────────────────────────────────────────────────────
// Shared spacing/type/color scale so every section in this panel reads as
// one system instead of independently-tuned magic numbers.
const COLOR = {
  surface: "#1e1e1e",
  border: "#2a2a2a",
  inputBg: "#212121",
  inputBorder: "#333",
  text: "#e2e2e2",
  textMuted: "#8a8a8a",
  textFaint: "#5a5a5a",
  accent: "#d4ff59",
  accentHover: "#bfe650",
  accentText: "#0a0a0a",
  dangerBg: "rgba(255,68,68,0.08)",
  dangerBorder: "#ff4444",
  dangerText: "#ff9d9d",
};
const SPACE = { xs: 4, sm: 8, md: 12, lg: 16 };
const RADIUS = 4;

const eyebrowStyle = {
  fontSize: "11px",
  fontWeight: 600,
  color: "#fff",
  opacity: 0.8,
  letterSpacing: "1px",
  textTransform: "uppercase",
};

const sectionStyle = {
  padding: `${SPACE.lg}px`,
  borderBottom: `1px solid ${COLOR.border}`,
};

const fieldLabelStyle = {
  fontSize: "11px",
  fontWeight: 500,
  color: "#fff",
  opacity: 0.6,
  textTransform: "uppercase",
  letterSpacing: "0.5px",
  display: "block",
  marginBottom: SPACE.sm,
};

const VECTOR_COLOR_OPTIONS = [
  { value: 'auto', label: 'Auto (Precision Balance)' },
  { value: '16', label: '16 Colors (High Detail)' },
  { value: '8', label: '8 Colors (Medium Detail)' },
  { value: '4', label: '4 Colors (Merges Shadows)' },
  { value: '2', label: '2 Colors (Solid / Line Art)' },
];

const helpTextStyle = {
  marginTop: SPACE.sm,
  fontSize: "11px",
  color: "#777",
  lineHeight: 1.5,
  fontWeight: 400,
};

const noticeStyle = {
  display: "flex",
  gap: "10px",
  alignItems: "flex-start",
  background: "rgba(255,255,255,0.03)",
  border: "1px solid rgba(255,255,255,0.08)",
  borderRadius: "8px",
  padding: "12px",
  fontSize: "11px",
  color: "#aaa",
  lineHeight: 1.5,
};

const noticeIconStyle = {
  flexShrink: 0,
  width: 16,
  height: 16,
  borderRadius: "50%",
  background: "rgba(255,255,255,0.1)",
  color: "#fff",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  fontWeight: "bold",
  fontSize: "10px"
};

/**
 * PropertiesPanel — Right sidebar.
 * Matches the "AI TRACE SETTINGS" design from the workspace screenshot.
 */
const PropertiesPanel = memo(function PropertiesPanel({
  project,
  separateArtCreditCost,
  traceState = "idle",
  isSavingCrop,
  cropSkipped = false,
  userCredits,
  extractionResolution = DEFAULT_EXTRACTION_RESOLUTION,
  onExtractionResolutionChange,
  garmentProvider = 'nano-banana',
  onGarmentProviderChange,
  consoleRef,
  onExecuteTrace,
  onRetryVector,
  onResumeUpscale,
  onDownloadSvg,
  onDownloadPsd,
  onDownloadRaster,
  onDownloadAll,
  onOpenCompare,
  onOpenCrop,
  onOpenRemoveBg,
  onOpenErase,
  onOpenAiEdit,
  onOpenTopUp,
  // Lifted to page.js: Extend Design re-runs the vectorize stage from there, so
  // the colour setting can no longer live only in this component.
  vectorColors,
  onVectorColorsChange,
  onReferenceCategoryChange,
  isSavingReferenceCategory = false,
  // Extend Design (in-canvas). The "Extend Design" action button becomes the
  // Proceed button while extendMode is on — same spot, per the requested flow.
  extendMode = false,
  extendProcessing = false,
  extendCanProceed = false,
  onEnterExtend,
  onProceedExtend,
  onCancelExtend,
  readOnly = false,
}) {
  const [downloading, setDownloading] = useState(null);
  const [exportError, setExportError] = useState('');
  const generationBarRef = useRef(null);
  const { option: localOpenAiOption, loading, error, retry: retryModels } = useExtractionModels(project, onGarmentProviderChange);
  const hasSvg = !!project?.svg_url;
  const canRetryVector = !!project?.upscaled_image_url && !hasSvg;
  const loadingModels = !canRetryVector && loading;
  const modelError = !canRetryVector && !!error;
  const openAiTestSelected = localOpenAiOption?.enabled && garmentProvider === 'openai';
  const modelChoiceAvailable = localOpenAiOption?.enabled && supportsExtractionResolution(project);
  const selectedModel = EXTRACTION_MODELS.find(model => model.value === (openAiTestSelected ? 'openai' : 'nano-banana'));
  const extractionModels = localOpenAiOption?.enabled && localOpenAiOption.configured
    ? EXTRACTION_MODELS.map(model => ({ ...model, badge: model.value === 'openai' ? 'Default · NEW' : null }))
    : EXTRACTION_MODELS;

  const isUnauthenticated = userCredits === null;
  const executionCost = extractionCredits(extractionResolution, project?.trace_type);
  const noCredits = !isUnauthenticated && userCredits < executionCost;
  const isCropped = hasPreparedSource(project)
    || (cropSkipped && !!project?.original_image_url && !isUniversalTraceType(project?.trace_type));
  const generating = traceState !== "idle";
  const isBusy = generating || isSavingCrop || extendMode || isSavingReferenceCategory || loadingModels;
  const isUniversal = project?.trace_type === "universal";
  const universalUnavailable = !UNIVERSAL_AVAILABLE && isUniversalTraceType(project?.trace_type);
  // Availability blocks creation/editing only. Real sharing permissions still
  // control exports, so owners can download their existing saved work.
  const editsLocked = readOnly || universalUnavailable;
  const editingAction = handler => (...args) => { if (!editsLocked) return handler?.(...args); };
  const referenceCategory = normalizeReferenceCategory(project?.canvas_data?.reference_category);
  const canResumeUpscale = canResumeTraceUpscale(project);
  // 'REFUNDED' is the sentinel a failed trace leaves in generated_image_url.
  const canExtend = !!project?.generated_image_url && project.generated_image_url !== "REFUNDED";

  const handleDownloadClick = async (type, handler) => {
    if (downloading || readOnly) return;
    setExportError('');
    setDownloading(type);
    try {
      await handler();
    } catch (error) {
      setExportError(error.message || 'Download failed. Please try again.');
    } finally {
      setDownloading(null);
    }
  };

  const cooldown = useRateCooldown('trace');
  const traceButtonLabel = generating ? "Generating"
    : cooldown ? `Retry in ${cooldown}s` : universalUnavailable
    ? "Temporarily Unavailable"
    : loadingModels
    ? "Loading models..."
    : modelError
    ? "Models unavailable"
    : isSavingCrop
    ? "Saving Crop..."
    : canRetryVector
    ? "Retry Syncraft Vector"
    : canResumeUpscale
    ? "Resume Syncraft Upscale (Free)"
    : isUnauthenticated
    ? "Login to Trace"
    : noCredits
    ? "Get More Credits"
    : !isCropped
    ? "Crop Image First"
    : "Generate Now";

  const showResolutionBar = !generating && supportsExtractionResolution(project) && !canRetryVector && !canResumeUpscale;
  const generationName = canRetryVector ? 'Syncraft Vector' : canResumeUpscale ? 'Syncraft Upscale'
    : modelError ? 'Models unavailable' : modelChoiceAvailable ? `${selectedModel.shortName} · ${extractionResolution}` : extractionDisplayName(extractionResolution);
  const generationCost = canRetryVector ? null : canResumeUpscale ? 'Free' : executionCost;
  const runTrace = () => {
    if (editsLocked || isBusy || modelError) return;
    if (canRetryVector) { onRetryVector?.(vectorColors); return; }
    if (canResumeUpscale) { onResumeUpscale?.(vectorColors); return; }
    if (isUnauthenticated || noCredits) { onOpenTopUp?.(); return; }
    if (isCropped) onExecuteTrace(vectorColors);
  };

  const svgActive = !readOnly && !!project?.svg_url && !downloading;
  const psdActive = !readOnly && !!project?.svg_url && !downloading && !isBusy;
  const pngActive = !readOnly && !!finalArtworkRaster(project) && !downloading && !isBusy;
  const canRemoveBg = !editsLocked && pngActive;
  const cutout = artworkCutout(project);
  const zipActive = !readOnly && (!!finalArtworkRaster(project) || hasSvg) && !downloading && !isBusy;
  const compareActive = !!project?.svg_url;
  const generationDetails = generating ? (
    <span className={styles.resolutionValue} role="status">{traceButtonLabel}</span>
  ) : <>
    <span className={styles.resolutionValue}>{generationName}</span>
    {generationCost !== null && <span className={styles.creditCost} aria-live="polite" aria-atomic="true">{typeof generationCost === 'number' ? <CreditAmount amount={generationCost} /> : generationCost}</span>}
  </>;

  return (
    <div className="workspace-properties" style={{ display: "flex", flexDirection: "column", color: COLOR.text }}>
      {readOnly && (
        <div role="status" style={{ ...noticeStyle, margin: `${SPACE.md}px ${SPACE.lg}px 0`, borderColor: "rgba(212,255,89,0.22)" }}>
          <span style={{ ...noticeIconStyle, color: COLOR.accent }}>i</span>
          <span>View-only access. Editing tools and exports are locked.</span>
        </div>
      )}

      {universalUnavailable && (
        <div role="status" style={{ ...noticeStyle, margin: `${SPACE.md}px ${SPACE.lg}px 0`, borderColor: "rgba(212,255,89,0.22)" }}>
          <span style={{ ...noticeIconStyle, color: COLOR.accent }}>i</span>
          <div>
            <strong style={{ display: "block", color: COLOR.text, marginBottom: 4 }}>Temporarily Unavailable</strong>
            <span>{UNIVERSAL_UNAVAILABLE_MESSAGE} {readOnly ? 'Saved files remain available to view.' : 'You can still view and download saved files.'}</span>
          </div>
        </div>
      )}

      {/* ── Reference category / vector settings ─────────────── */}
      <div style={sectionStyle}>
        <label htmlFor="workspace-reference-setting" style={fieldLabelStyle}>{isUniversal ? 'Reference Category' : 'Vector Engine (Beta)'}</label>
        <div style={{ display: 'grid', minWidth: 0 }}>
          <Select
            id="workspace-reference-setting"
            aria-label={isUniversal ? 'Reference Category' : 'Vector Engine (Beta)'}
            aria-describedby="workspace-reference-help"
            disabled={editsLocked || (isUniversal && isBusy)}
            value={isUniversal ? referenceCategory : vectorColors}
            onChange={(e) => { if (!editsLocked) return isUniversal ? onReferenceCategoryChange?.(e.target.value) : onVectorColorsChange(e.target.value); }}
          >
            {(isUniversal ? REFERENCE_CATEGORIES : VECTOR_COLOR_OPTIONS).map(category => (
              <option key={category.value} value={category.value}>{category.label}</option>
            ))}
          </Select>
        </div>
        <p id="workspace-reference-help" role={isSavingReferenceCategory ? 'status' : undefined} style={helpTextStyle}>
          {isUniversal
            ? isSavingReferenceCategory ? 'Saving category...' : REFERENCE_CATEGORIES.find(category => category.value === referenceCategory).description
            : 'Automatically balances detail and performance for the best vector output.'}
        </p>
      </div>

      {/* ── Notice ───────────────────────────────────────────── */}
      {/* Single always-visible notice — previously duplicated between an
          "Advanced Settings" accordion and the Actions section, toggling
          on the same collapse state and showing near-identical text. */}
      {!universalUnavailable && <div style={{ padding: `${SPACE.md}px ${SPACE.lg}px`, borderBottom: `1px solid ${COLOR.border}` }}>
        <div style={noticeStyle}>
          <span style={noticeIconStyle}>!</span>
          <span>{project?.trace_type === "universal"
            ? "Crop around the complete visible printed design. Hidden, cropped, or wrapped-back areas will not be claimed as exact."
            : "Not satisfied with the result? Run it again—AI can make mistakes or generate random details."}</span>
        </div>
      </div>}

      {/* ── Activity Log ─────────────────────────────────────── */}
      <div className={styles.activitySection}>
        <span className={styles.activityHeading} style={eyebrowStyle}>Activity</span>
        <div className="console-area" ref={consoleRef} role="log" aria-label="Generation activity" aria-live="polite" aria-relevant="additions text" />
        <div className={styles.activityEmpty}>
          <p className={styles.activityEmptyTitle}>Ready when you are</p>
          <p className={styles.activityEmptyHint}>Choose 1K, 2K or 4K, then tap ↑ to start. Progress will appear here.</p>
        </div>
      </div>

      {/* ── Actions ────────────────────────────────────────── */}
      <div data-sidebar-tools style={{ ...sectionStyle, flexShrink: 0 }}>
        <span data-sidebar-panel-only style={{ ...eyebrowStyle, display: "block", marginBottom: SPACE.md }}>Actions</span>
        <div className="workspace-tool-list" style={{ display: "flex", flexDirection: "column", gap: 0 }}>
          <ObjectLayersAction project={project} creditCost={separateArtCreditCost} disabled={readOnly || isBusy || !project}
            style={secondaryBtnStyle(!readOnly && !isBusy && !!project)} costClassName={styles.actionCost} />
          <button
            type="button"
            onClick={editingAction(onOpenAiEdit)}
            disabled={editsLocked || isBusy || !canExtend}
            style={secondaryBtnStyle(!editsLocked && !isBusy && canExtend)}
            title={canExtend ? "AI Edit: Describe a change to your generated artwork" : "Generate artwork first to unlock AI Edit"}
          >
            <WandSparkles size={14} aria-hidden="true" /><span data-sidebar-label>AI Edit</span><span className="workspace-tool-new" style={{ marginLeft: 0 }}>NEW</span><CreditAmount className={styles.actionCost} amount={CREDIT_COST.artworkEdit} unit="" />
          </button>
          <button
            type="button"
            onClick={() => { if (canRemoveBg) onOpenRemoveBg?.(); }}
            disabled={!canRemoveBg}
            title={cutout ? "View transparent PNG" : finalArtworkRaster(project) ? "Remove the background from the generated artwork" : "Generate artwork first to unlock Remove BG"}
            style={secondaryBtnStyle(canRemoveBg)}
            onMouseOver={e => { if (canRemoveBg) e.currentTarget.style.borderColor = "#484848"; }}
            onMouseOut={e => { if (canRemoveBg) e.currentTarget.style.borderColor = COLOR.border; }}
          >
            <ImageMinus size={14} aria-hidden="true" /><span data-sidebar-label>Remove BG</span>
            {cutout ? <span className={styles.actionCost}>View PNG</span> : <CreditAmount className={styles.actionCost} amount={CREDIT_COST.removeBg} unit="" />}
          </button>
          {/* Extend operates on the flat extract rather than the original upload,
              so it only unlocks once Stage 1 has produced one. In extend mode this
              same button becomes the Proceed/generate action (per the requested
              flow), with a Cancel beneath it. */}
          {!extendMode ? (
            <button
              onClick={editingAction(onEnterExtend)}
              disabled={editsLocked || isBusy || !canExtend}
              style={secondaryBtnStyle(!editsLocked && !isBusy && canExtend)}
              onMouseOver={e => { if (!editsLocked && !isBusy && canExtend) e.currentTarget.style.borderColor = "#484848"; }}
              onMouseOut={e => { if (!editsLocked && !isBusy && canExtend) e.currentTarget.style.borderColor = COLOR.border; }}
              title={canExtend ? "Extend Design: Drag the canvas edges to add space, then generate" : "Generate artwork first to unlock Extend Design"}
            >
              <Expand size={14} aria-hidden="true" /><span data-sidebar-label>Extend Design</span><CreditAmount className={styles.actionCost} amount={CREDIT_COST.extend} unit="" />
            </button>
          ) : (
            <>
              <button
                className="workspace-tool-primary"
                onClick={editingAction(onProceedExtend)}
                disabled={editsLocked || !extendCanProceed || extendProcessing}
                aria-busy={extendProcessing}
                title={extendProcessing ? "Generating" : "Generate extended design"}
                style={primaryExtendBtnStyle(!editsLocked && extendCanProceed && !extendProcessing)}
              >
                {extendProcessing ? (
                  <><GenerationLogo size={16} /><span data-sidebar-label>Generating</span></>
                ) : (
                  <><Expand size={14} aria-hidden="true" /><span data-sidebar-label>Extend Design</span><CreditAmount amount={CREDIT_COST.extend} unit="" /></>
                )}
              </button>
              <button
                onClick={onCancelExtend}
                disabled={extendProcessing}
                title="Cancel extension"
                style={secondaryBtnStyle(!extendProcessing)}
                onMouseOver={e => { if (!extendProcessing) e.currentTarget.style.borderColor = "#484848"; }}
                onMouseOut={e => { if (!extendProcessing) e.currentTarget.style.borderColor = COLOR.border; }}
              >
                <X size={14} aria-hidden="true" /><span data-sidebar-label>Cancel</span>
              </button>
            </>
          )}
          <button
            onClick={editingAction(onOpenErase)}
            disabled={editsLocked || isBusy}
            title="Erase Noise"
            style={secondaryBtnStyle(!editsLocked && !isBusy)}
            onMouseOver={e => { if (!editsLocked && !isBusy) e.currentTarget.style.borderColor = "#484848"; }}
            onMouseOut={e => { if (!editsLocked && !isBusy) e.currentTarget.style.borderColor = COLOR.border; }}
          >
            <Eraser size={14} aria-hidden="true" /><span data-sidebar-label>Erase Noise</span>
          </button>
          <button
            onClick={editingAction(onOpenCrop)}
            disabled={editsLocked || isBusy}
            title="Crop Region"
            style={secondaryBtnStyle(!editsLocked && !isBusy)}
            onMouseOver={e => { if (!editsLocked && !isBusy) e.currentTarget.style.borderColor = "#484848"; }}
            onMouseOut={e => { if (!editsLocked && !isBusy) e.currentTarget.style.borderColor = COLOR.border; }}
          >
            <Scissors size={14} aria-hidden="true" /><span data-sidebar-label>Crop Region</span>
          </button>
        </div>
      </div>

      {/* Run Syncraft and Compare intentionally share one workflow slot. Once
          an SVG exists, Compare replaces Run without becoming an export item. */}
      <div data-sidebar-tools style={{ ...sectionStyle, flexShrink: 0 }}>
        {/* Keep the same fill mounted through the switch to Compare so it can finish. */}
        <div className={styles.generationBar} data-sidebar-generation-bar data-generation-progress ref={generationBarRef}
          data-generation-phase={hasSvg ? 'complete' : generating ? traceState : undefined}>
          {!hasSvg ? (
            <>
              {showResolutionBar ? <div className={styles.resolutionPicker} data-sidebar-panel-only>
                {modelChoiceAvailable ? <ExtractionGenerationSettings models={extractionModels} selectedModel={selectedModel} configured={localOpenAiOption.configured}
                  resolution={extractionResolution} anchorRef={generationBarRef} disabled={editsLocked || isBusy}
                  onModelChange={onGarmentProviderChange} onResolutionChange={onExtractionResolutionChange}>{generationDetails}</ExtractionGenerationSettings> : (
                <Select compact portal portalAnchorRef={generationBarRef} displayLabel={generationDetails} aria-label="Extraction resolution" value={extractionResolution}
                  disabled={editsLocked || isBusy || modelError}
                  onChange={event => { if (!editsLocked && !isBusy) onExtractionResolutionChange?.(event.target.value); }}>
                  {EXTRACTION_RESOLUTIONS.map(option => <option key={option.value} value={option.value}>{modelChoiceAvailable ? option.value : `${option.label} · ${option.value}`} - {extractionCredits(option.value, project?.trace_type)} credits</option>)}
                </Select>)}
              </div> : <div className={styles.generationDetails} data-sidebar-panel-only data-disabled={editsLocked || isBusy}>{generationDetails}</div>}
              <button type="button" className={styles.generateButton}
                onClick={runTrace} disabled={cooldown > 0 || editsLocked || isBusy || modelError || (!canRetryVector && !isCropped && !noCredits)}
                aria-label={traceButtonLabel === 'Generate Now' ? `Generate now with ${generationName} at ${extractionResolution} for ${executionCost} credits` : traceButtonLabel}
                title={traceButtonLabel === 'Generate Now' ? `${generationName} · ${executionCost} credits` : traceButtonLabel}
                aria-busy={generating}>
                {generating ? <GenerationLogo size={24} /> : (
                  <span className={styles.generateCircle}>
                    <ArrowUp size={20} strokeWidth={1.8} aria-hidden="true" />
                  </span>
                )}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onOpenCompare}
              disabled={!compareActive}
              className={styles.compareBar}
              title="Compare the original image and your result"
            >
              <span className={styles.compareLabel}>
                <Columns2 size={16} strokeWidth={1.7} aria-hidden="true" />
                <span data-sidebar-label>Compare before &amp; after</span>
              </span>
            </button>
          )}
        </div>
        {!hasSvg && !isBusy && traceButtonLabel !== 'Generate Now' && <p className={styles.generationStatus} data-sidebar-panel-only role="status">{traceButtonLabel}{modelError && <> · <button type="button" className={styles.modelRetry} onClick={retryModels}>Retry models</button></>}</p>}
      </div>

      {/* ── Exportation ────────────────────────────────────────── */}
      <div data-sidebar-tools style={{ ...sectionStyle, flexShrink: 0, borderBottom: "none" }}>
        <span data-sidebar-panel-only style={{ ...eyebrowStyle, display: "block", marginBottom: SPACE.md }}>Exportation</span>

        <div className="workspace-tool-list" style={{ display: "flex", flexDirection: "column", gap: 0 }}>
          <button disabled={!svgActive} style={secondaryBtnStyle(svgActive)} onClick={() => handleDownloadClick('svg', onDownloadSvg)} title={hasSvg ? 'Download the saved vector' : 'Generate the Vector SVG first'}>
            {downloading === 'svg' ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <AdobeAppIcon app="ai" active={svgActive} />}
            <span data-sidebar-label>Export as SVG</span>
          </button>
          <button disabled={!psdActive} style={secondaryBtnStyle(psdActive)} onClick={() => handleDownloadClick('psd', onDownloadPsd)} title={hasSvg ? 'Create a PSD with rasterized SVG layers' : 'Generate the Vector SVG first'}>
            {downloading === 'psd' ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <AdobeAppIcon app="ps" active={psdActive} />}
            <span data-sidebar-label>{downloading === 'psd' ? 'Preparing PSD…' : 'Export as PSD'}</span>
          </button>
          <button onClick={() => handleDownloadClick('raster', () => onDownloadRaster('png'))} disabled={!pngActive} style={secondaryBtnStyle(pngActive)} title="Export as PNG">
            {downloading === 'raster' ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}
            <span data-sidebar-label>{downloading === 'raster' ? 'Preparing PNG…' : 'Export as PNG'}</span>
          </button>
          <button disabled={!pngActive} style={secondaryBtnStyle(pngActive)} onClick={() => handleDownloadClick('jpg', () => onDownloadRaster('jpg'))} title="Export as JPEG: Transparent areas use a white background">
            {downloading === 'jpg' ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}
            <span data-sidebar-label>{downloading === 'jpg' ? 'Preparing JPEG…' : 'Export as JPEG'}</span>
          </button>
          <button type="button" disabled={!zipActive} onClick={() => handleDownloadClick('all', onDownloadAll)} style={secondaryBtnStyle(zipActive)} title="Download all files (ZIP)">
            {downloading === 'all' ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <FolderDown size={14} aria-hidden="true" />}
            <span data-sidebar-label>{downloading === 'all' ? 'Preparing ZIP…' : 'Download all files (ZIP)'}</span>
          </button>
          {exportError && <p role="alert" data-sidebar-error title={exportError} style={{ color: COLOR.dangerText, fontSize: 12, margin: '8px 0 0' }}><span data-sidebar-label>{exportError}</span></p>}
          {project?.adobePluginsAvailable && ['mockup', 'logo'].includes(project.trace_type) && (
            <a href="/adobe-plugins" data-sidebar-panel-only style={{ margin: '8px 0', fontSize: 12 }}>Get the Photoshop plugin</a>
          )}
        </div>
      </div>
    </div>
  );
});

function secondaryBtnStyle(active) {
  return {
    width: "100%",
    background: COLOR.surface,
    border: `1px solid ${COLOR.border}`,
    borderRadius: RADIUS,
    color: active ? "#bbb" : COLOR.textFaint,
    padding: "10px 16px",
    fontSize: "11px",
    fontWeight: 600,
    textTransform: "uppercase",
    letterSpacing: "0.5px",
    cursor: active ? "pointer" : "not-allowed",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: SPACE.sm,
    opacity: active ? 1 : 0.45,
    transition: "all 0.2s",
  };
}

// Accent "Proceed" button shown in the Actions slot during extend mode.
function primaryExtendBtnStyle(active) {
  return {
    width: "100%",
    background: active ? COLOR.accent : "rgba(212,255,89,0.15)",
    border: `1px solid ${active ? COLOR.accent : "rgba(212,255,89,0.3)"}`,
    borderRadius: RADIUS,
    color: active ? COLOR.accentText : "#7a7f6a",
    padding: "10px 16px",
    fontSize: "11px",
    fontWeight: 800,
    textTransform: "uppercase",
    letterSpacing: "0.5px",
    cursor: active ? "pointer" : "not-allowed",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: SPACE.sm,
    transition: "all 0.2s",
  };
}

export default PropertiesPanel;
