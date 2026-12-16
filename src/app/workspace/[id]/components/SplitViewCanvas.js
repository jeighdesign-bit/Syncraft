"use client";

import { memo, useMemo, useState, useRef, useEffect, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import { Maximize, AlertCircle, Zap, Expand } from "lucide-react";
import GenerationLoading from '@/components/GenerationLoading';
import SvgPreview from '@/components/SvgPreview';
import ExtendCanvas from "./ExtendCanvas";
import WorkspaceTabs from "@/components/WorkspaceTabs";
import { canvasImageUrl, canvasZoomLayout, preferredCanvasTab, zoomMotion } from '@/lib/workspacePreview.mjs';

function PreviewFeedback({ error = false, label, onRetry, host }) {
  const feedback = (
    <div role={error ? 'alert' : 'status'} style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 20, color: '#c6c6c6', textAlign: 'center', fontSize: 13, background: '#151515', zIndex: 10, pointerEvents: error ? 'auto' : 'none' }}>
      {error ? <AlertCircle size={22} aria-hidden="true" /> : <GenerationLoading label={`Loading ${label.toLowerCase()} preview`} />}
      {error && <span>Preview couldn't load. Your saved file is safe.</span>}
      {error && <button onClick={onRetry} aria-label={`Retry ${label.toLowerCase()} preview`} style={{ minHeight: 44, padding: '8px 18px', background: '#d4ff59', color: '#151515', border: 0, borderRadius: 6, cursor: 'pointer', fontWeight: 600 }}>Retry preview</button>}
    </div>
  );
  return host ? createPortal(feedback, host) : feedback;
}

function RasterPreview({ url, alt, style, onLoad, feedbackHost, contentScale = 1 }) {
  const [attempt, setAttempt] = useState(0);
  const [readyKey, setReadyKey] = useState(null);
  const [failedKey, setFailedKey] = useState(null);
  const key = `${url}:${attempt}`;
  const loaded = readyKey === key;
  const failed = failedKey === key && !loaded;
  const source = attempt ? `${url}&preview_retry=${attempt}` : url;
  const checkedImage = useRef(null);

  function checkImage(image) {
    // Cached images may finish before hydration. Validate each element only once.
    if (!image || checkedImage.current === image) return;
    checkedImage.current = image;
    if (!image.naturalWidth || !image.naturalHeight) { setFailedKey(key); return; }
    setReadyKey(key);
    setFailedKey(null);
    onLoad?.(image);
  }

  useEffect(() => {
    if (!url || loaded || failed) return;
    const timer = setTimeout(() => setFailedKey(key), 45_000);
    return () => clearTimeout(timer);
  }, [url, key, loaded, failed]);

  return <div style={{ position: 'relative', width: '100%', height: '100%', minWidth: 0, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }} aria-busy={!loaded && !failed}>
    <img key={key} src={source} alt={alt} draggable={false} decoding="async"
      ref={image => { if (image?.complete) checkImage(image); }}
      onLoad={event => checkImage(event.currentTarget)}
      onError={() => setFailedKey(key)}
      style={{ ...style, transform: `${style?.transform || ''} scale(${contentScale})`, transformOrigin: 'center', visibility: loaded ? 'visible' : 'hidden' }} />
    {!loaded && <PreviewFeedback error={failed} label={alt} host={feedbackHost} onRetry={() => setAttempt(value => value + 1)} />}
  </div>;
}

// Measure the contained artwork, including any in-flight transform. The fixed
// canvas padding means its actual size doesn't scale exactly with zoomLevel.
function artworkBounds(pane) {
  const frame = pane?.querySelector?.('.split-canvas-preview-frame');
  const image = frame?.querySelector('img');
  if (!image?.naturalWidth || !image.naturalHeight) return null;
  const rect = frame.firstElementChild.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  return {
    frame,
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
    size: Math.min(rect.width / image.naturalWidth, rect.height / image.naturalHeight),
  };
}

const SplitViewCanvas = memo(function SplitViewCanvas({
  project,
  traceState,
  nodeErrors,
  leftControls,
  vectorOnly = false,
  // Extend Design in-canvas editor. When extendMode is on, the output pane
  // becomes the drag-to-expand surface instead of the normal image view.
  extendMode = false,
  extendPads,
  extendSource,
  extendProcessing = false,
  onExtendPadsChange,
  onExtendSourceLoad,
  onUpscaleOutputInvalid,
}) {
  const [activeTab, setActiveTab] = useState("generated");
  const outputTab = vectorOnly ? "svg" : activeTab;
  const isUpscale = project?.trace_type === "upscale";
  const [zoomLevel, setZoomLevel] = useState(1);
  const leftScrollRef = useRef(null);
  const rightScrollRef = useRef(null);
  const isSyncingLeft = useRef(false);
  const isSyncingRight = useRef(false);
  const containerRef = useRef(null);

  const currentZoom = useRef(zoomLevel);
  currentZoom.current = zoomLevel;
  const [leftPane, setLeftPane] = useState(null);
  const [rightPane, setRightPane] = useState(null);
  const pendingZoom = useRef(null);
  const zoomAnimations = useRef([]);
  const [zooming, setZooming] = useState(false);
  const settleTimer = useRef(null);
  const zoomFrame = useRef(null);
  const queuedZoom = useRef(null);
  const panFrame = useRef(null);
  const drag = useRef(null);

  // Batch wheel bursts and anchor toolbar zooms to the viewport center.
  function queueZoom(delta, pane, x, y) {
    if (!pane) return;
    const from = queuedZoom.current?.level ?? currentZoom.current;
    const level = delta === 'fit' ? 1 : Math.min(5, Math.max(1, from + delta));
    if (level === from) return;
    queuedZoom.current = { level, pane, x, y };
    if (zoomFrame.current !== null) return;
    zoomFrame.current = requestAnimationFrame(() => {
      zoomFrame.current = null;
      const next = queuedZoom.current;
      queuedZoom.current = null;
      if (next.level === currentZoom.current) return;
      const scale = next.level / currentZoom.current;
      const anchorX = next.x ?? next.pane.clientWidth / 2;
      const anchorY = next.y ?? next.pane.clientHeight / 2;
      const panes = [leftScrollRef.current, rightScrollRef.current];
      const motion = zoomMotion(next.level - currentZoom.current);
      const rect = next.pane.getBoundingClientRect();
      pendingZoom.current = {
        before: panes.map(artworkBounds),
        active: panes.indexOf(next.pane),
        x: rect.left + anchorX,
        y: rect.top + anchorY,
        motion,
        left: (next.pane.scrollLeft + anchorX) * scale - anchorX,
        top: (next.pane.scrollTop + anchorY) * scale - anchorY,
      };
      currentZoom.current = next.level;
      setZooming(motion.duration > 0);
      setZoomLevel(next.level);
      clearTimeout(settleTimer.current);
      if (motion.duration) settleTimer.current = setTimeout(() => setZooming(false), motion.duration + 60);
    });
  }

  function cancelGestures() {
    if (zoomFrame.current !== null) cancelAnimationFrame(zoomFrame.current);
    if (panFrame.current !== null) cancelAnimationFrame(panFrame.current);
    clearTimeout(settleTimer.current);
    for (const animation of zoomAnimations.current) animation.cancel();
    zoomAnimations.current = [];
    pendingZoom.current = null;
    zoomFrame.current = panFrame.current = queuedZoom.current = drag.current = null;
  }

  // Scroll to zoom to pointer
  const extendModeRef = useRef(extendMode);
  extendModeRef.current = extendMode;

  useEffect(() => {
    const handleWheel = (e) => {
      if (extendModeRef.current) return; // no zoom while extending
      const leftScroll = leftScrollRef.current;
      const rightScroll = rightScrollRef.current;
      if (!leftScroll || !rightScroll) return;

      const rectL = leftScroll.getBoundingClientRect();
      const rectR = rightScroll.getBoundingClientRect();

      let active, rect;
      if (e.clientX >= rectL.left && e.clientX <= rectL.right && e.clientY >= rectL.top && e.clientY <= rectL.bottom) {
        active = leftScroll;
        rect = rectL;
      } else if (e.clientX >= rectR.left && e.clientX <= rectR.right && e.clientY >= rectR.top && e.clientY <= rectR.bottom) {
        active = rightScroll;
        rect = rectR;
      } else {
        return;
      }

      // The wheel is the workspace's primary zoom gesture. Restricting it to
      // the image panes avoids changing zoom while users scroll elsewhere.
      e.preventDefault();
      queueZoom(-Math.sign(e.deltaY) * 0.25, active, e.clientX - rect.left, e.clientY - rect.top);
    };

    const node = containerRef.current;
    if (node) {
      node.addEventListener("wheel", handleWheel, { passive: false });
    }
    return () => {
      cancelGestures();
      if (node) {
        node.removeEventListener("wheel", handleWheel);
      }
    };
  }, []);

  function scrollPanes(left, top) {
    if (!leftScrollRef.current || !rightScrollRef.current) return;
    isSyncingLeft.current = true;
    isSyncingRight.current = true;
    leftScrollRef.current.scrollLeft = rightScrollRef.current.scrollLeft = left;
    leftScrollRef.current.scrollTop = rightScrollRef.current.scrollTop = top;
  }

  useLayoutEffect(() => {
    const zoom = pendingZoom.current;
    if (!zoom) return;
    pendingZoom.current = null;
    for (const animation of zoomAnimations.current) animation.cancel();
    zoomAnimations.current = [];
    const panes = [leftScrollRef.current, rightScrollRef.current];
    const pane = panes[zoom.active];
    const start = zoom.before[zoom.active];
    const end = artworkBounds(pane);
    if (zoomLevel === 1) {
      scrollPanes(0, 0);
    } else if (start && end) {
      // Keep the point under the cursor fixed, even on a mid-zoom reversal.
      const scale = end.size / start.size;
      scrollPanes(
        pane.scrollLeft + end.x - zoom.x + (zoom.x - start.x) * scale,
        pane.scrollTop + end.y - zoom.y + (zoom.y - start.y) * scale,
      );
    } else {
      scrollPanes(zoom.left, zoom.top);
    }
    if (!zoom.motion.duration) return;

    // Commit size and scroll once, then interpolate only transforms. Both
    // panes use the same timeline, with the browser clamping edge scrolls.
    const after = panes.map(artworkBounds);
    after.forEach((to, index) => {
      const from = zoom.before[index];
      if (!from || !to?.frame.animate || from.frame !== to.frame) return;
      const dx = from.x - to.x;
      const dy = from.y - to.y;
      zoomAnimations.current.push(to.frame.animate([
        { transform: `translate3d(${dx}px, ${dy}px, 0) scale(${from.size / to.size})` },
        { transform: 'translate3d(0, 0, 0) scale(1)' },
      ], zoom.motion));
    });
  }, [zoomLevel]);

  // Drag to pan state
  const [isGrabbing, setIsGrabbing] = useState(false);

  const handlePointerDown = (e) => {
    if (e.button !== 0) return;
    if (extendMode) return; // the extend editor owns pointer input
    if (e.target.closest('button')) return;
    if (zoomLevel <= 1 || drag.current || !leftScrollRef.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsGrabbing(true);
    drag.current = {
      id: e.pointerId,
      x: leftScrollRef.current.scrollLeft + e.clientX,
      y: leftScrollRef.current.scrollTop + e.clientY,
    };
  };

  const handlePointerMove = (e) => {
    const pan = drag.current;
    if (!pan || pan.id !== e.pointerId) return;
    pan.left = pan.x - e.clientX;
    pan.top = pan.y - e.clientY;
    if (panFrame.current !== null) return;
    panFrame.current = requestAnimationFrame(() => {
      panFrame.current = null;
      scrollPanes(pan.left, pan.top);
    });
  };

  const handlePointerUp = (e) => {
    const pan = drag.current;
    if (!pan || pan.id !== e.pointerId) return;
    if (panFrame.current !== null) {
      cancelAnimationFrame(panFrame.current);
      panFrame.current = null;
      scrollPanes(pan.left, pan.top);
    }
    drag.current = null;
    setIsGrabbing(false);
  };

  // Derive proxy URLs
  const proxyOriginal = useMemo(() =>
    project?.original_image_url
      ? `/api/proxy?url=${encodeURIComponent(project.original_image_url)}`
      : null,
  [project?.original_image_url]);


  const proxyGenerated = useMemo(() =>
    project?.generated_image_url
      ? `/api/proxy?url=${encodeURIComponent(project.generated_image_url)}`
      : null,
  [project?.generated_image_url]);

  const proxyUpscaled = useMemo(() =>
    project?.upscaled_image_url
      ? `/api/proxy?url=${encodeURIComponent(project.upscaled_image_url)}`
      : null,
  [project?.upscaled_image_url]);

  const proxySvg = useMemo(() =>
    project?.svg_url
      ? `/api/proxy?url=${encodeURIComponent(project.svg_url)}`
      : null,
  [project?.svg_url]);

  const previewOriginal = canvasImageUrl(proxyOriginal);
  const previewGenerated = canvasImageUrl(proxyGenerated);
  // Artwork Preview is the fidelity-inspection surface: render the saved upscale
  // itself so zooming reveals its real pixels instead of a 1600px derivative.
  const fullResolutionUpscaled = canvasImageUrl(proxyUpscaled, { fullResolution: true });
  const artworkPreview = fullResolutionUpscaled || previewGenerated;
  const zoomLayout = canvasZoomLayout(zoomLevel);
  const zoomScrollStyle = { position: 'relative', overflow: 'clip', width: `${zoomLayout.scrollPercent}%`, height: `${zoomLayout.scrollPercent}%`, minWidth: '100%', minHeight: '100%' };
  const fitCanvas = () => {
    cancelGestures();
    setZooming(false);
    setIsGrabbing(false);
    currentZoom.current = 1;
    for (const scroll of [leftScrollRef.current, rightScrollRef.current]) {
      if (!scroll) continue;
      scroll.scrollLeft = 0;
      scroll.scrollTop = 0;
    }
    setZoomLevel(1);
  };

  // Match the uploaded orientation, including tall lanyard artwork.
  const rasterPreviewStyle = {
    width: "100%", height: "100%", minWidth: 0, minHeight: 0,
    objectFit: "contain", imageRendering: "auto",
  };

  // Sync scroll positions proportionally
  const handleLeftScroll = (e) => {
    if (isSyncingLeft.current) {
      isSyncingLeft.current = false;
      return;
    }
    if (rightScrollRef.current) {
      isSyncingRight.current = true;
      const l = e.target;
      const r = rightScrollRef.current;
      const maxLX = l.scrollWidth - l.clientWidth;
      const maxRX = r.scrollWidth - r.clientWidth;
      if (maxLX > 0 && maxRX > 0) r.scrollLeft = (l.scrollLeft / maxLX) * maxRX;

      const maxLY = l.scrollHeight - l.clientHeight;
      const maxRY = r.scrollHeight - r.clientHeight;
      if (maxLY > 0 && maxRY > 0) r.scrollTop = (l.scrollTop / maxLY) * maxRY;
    }
  };

  const handleRightScroll = (e) => {
    if (isSyncingRight.current) {
      isSyncingRight.current = false;
      return;
    }
    if (leftScrollRef.current) {
      isSyncingLeft.current = true;
      const r = e.target;
      const l = leftScrollRef.current;
      const maxLX = l.scrollWidth - l.clientWidth;
      const maxRX = r.scrollWidth - r.clientWidth;
      if (maxLX > 0 && maxRX > 0) l.scrollLeft = (r.scrollLeft / maxRX) * maxLX;

      const maxLY = l.scrollHeight - l.clientHeight;
      const maxRY = r.scrollHeight - r.clientHeight;
      if (maxLY > 0 && maxRY > 0) l.scrollTop = (r.scrollTop / maxRY) * maxLY;
    }
  };

  // Determine active URL
  let activeUrl = null;
  if (outputTab === "generated") activeUrl = previewGenerated;
  else if (outputTab === "upscaled") activeUrl = artworkPreview;
  else if (outputTab === "svg") activeUrl = proxySvg;

  // Extend operates on the flat extract — force that tab while editing.
  useEffect(() => {
    if (extendMode) setActiveTab("generated");
  }, [extendMode]);

  // Auto-switch tabs when new stages complete OR start
  useEffect(() => {
    if (extendMode) return; // don't fight the forced tab during extend
    if (traceState === "step1") setActiveTab("generated");
    else if (traceState === "step2") setActiveTab("upscaled");
    else if (traceState === "step3") setActiveTab("svg");
    else if (traceState === "idle") {
      setActiveTab(preferredCanvasTab(project));
      fitCanvas();
    }
  }, [extendMode, traceState, project?.svg_url, project?.upscaled_image_url, project?.generated_image_url]);

  const renderStatus = () => {
    if (traceState !== "idle") {
      return (
        <div style={{ position: 'relative', width: '100%', height: '100%', display: 'flex', justifyContent: 'center', alignItems: 'center', overflow: 'hidden', backgroundColor: '#1a1a1a' }}>
          <div
            style={previewOriginal ? {
              width: '100%',
              height: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              maskImage: `url(${previewOriginal})`,
              maskSize: 'contain',
              maskPosition: 'center',
              maskRepeat: 'no-repeat',
              WebkitMaskImage: `url(${previewOriginal})`,
              WebkitMaskSize: 'contain',
              WebkitMaskPosition: 'center',
              WebkitMaskRepeat: 'no-repeat'
            } : {}}
          >
            {previewOriginal && (
              <img
                src={previewOriginal}
                alt="Processing Background"
                referrerPolicy="no-referrer"
                decoding="async"
                style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
              />
            )}
          </div>
          <GenerationLoading label={vectorOnly ? "Vectorizing artwork" : undefined} />
        </div>
      );
    }
    if (nodeErrors?.step2 || nodeErrors?.step3 || nodeErrors?.step4) {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#ff4444' }}>
          <AlertCircle size={32} style={{ marginBottom: '15px' }} />
          Trace Failed
        </div>
      );
    }
    if (!activeUrl) {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#666', gap: '16px' }}>
          <Zap size={24} strokeWidth={1.5} style={{ color: '#444' }} />
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: '400', letterSpacing: '0.3px', color: '#666' }}>
            Awaiting <span style={{ color: '#d4ff59', fontWeight: '500', opacity: 0.8 }}>{vectorOnly ? "Vectorization" : isUpscale ? "4K Upscale" : "Auto-Trace"}</span>
          </div>
        </div>
      );
    }
    return null;
  };

  // Extraction and upscale share one visible artwork tab while the pipeline
  // and Extend mode keep using their existing source states.
  const visibleTab = !isUpscale && outputTab === "generated" ? "upscaled" : outputTab;
  const tabs = vectorOnly ? [{ id: "svg", label: "VECTOR PRO PREVIEW", hasContent: !!proxySvg }] : isUpscale
    ? [{ id: "generated", label: "4X SYNCRAFT UPSCALE", hasContent: !!project?.generated_image_url }]
    : [
        { id: "upscaled", label: "ARTWORK PREVIEW", hasContent: !!artworkPreview },
        { id: "svg", label: "VECTOR PRO PREVIEW", hasContent: !!proxySvg },
      ];

  return (
    <div ref={containerRef} className="split-canvas" style={{ display: "flex", flexDirection: "column", height: "100%", width: "100%", backgroundColor: "#1a1a1a", position: "relative" }}>

      {/* ── Sub-toolbar: tool buttons LEFT, Tabs CENTER, zoom controls RIGHT ── */}
      <div className="split-canvas-toolbar">

        {/* Left: tool buttons (only in idle) */}
        <div className="canvas-toolbar-side canvas-toolbar-side--left">
          {leftControls}
        </div>

        {/* Center: right-panel tab label (Segmented Control) */}
        <WorkspaceTabs items={tabs} value={visibleTab} disabled={extendMode} label="Output versions"
          className={isUpscale ? undefined : "split-canvas-toolbar__preview-tabs"} onChange={setActiveTab} />

        {/* Right: zoom controls — replaced by an Extend-mode hint while editing */}
        <div className="canvas-toolbar-side canvas-toolbar-side--right">
          {extendMode ? (
            <div style={{ display: "flex", alignItems: "center", gap: "6px", color: "#d4ff59", fontSize: "11px", fontWeight: 600, letterSpacing: "0.5px" }}>
              <Expand size={13} /> EXTEND MODE
            </div>
          ) : (
            <div className="canvas-zoom" role="group" aria-label="Canvas zoom">
              <button type="button" aria-label="Zoom out" disabled={zoomLevel <= 1} onClick={() => queueZoom(-0.25, leftScrollRef.current)}>−</button>
              <span className="canvas-zoom__value">{Math.round(zoomLevel * 100)}%</span>
              <button type="button" aria-label="Zoom in" disabled={zoomLevel >= 5} onClick={() => queueZoom(0.25, leftScrollRef.current)}>+</button>
              <span className="canvas-zoom__divider" aria-hidden="true" />
              <button type="button" className="canvas-zoom__fit" aria-label="Fit images to canvas" onClick={() => queueZoom('fit', leftScrollRef.current)}>
                <Maximize size={14} /> Fit
              </button>
            </div>
          )}
        </div>
      </div>

      {/* ── Main canvas area ── */}
      <div className="split-canvas-panes"
        style={{
          display: "flex",
          flex: 1,
          overflow: "hidden",
          cursor: isGrabbing ? "grabbing" : (zoomLevel > 1 ? "grab" : "default"),
          userSelect: "none",
          touchAction: zoomLevel > 1 ? "none" : "pan-y pinch-zoom",
          backgroundColor: "#111111",
          backgroundImage: "radial-gradient(rgba(255, 255, 255, 0.12) 1.5px, transparent 1.5px)",
          backgroundSize: "24px 24px",
          backgroundPosition: "0 0"
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onLostPointerCapture={handlePointerUp}
      >
        {/* LEFT PANEL: Original Image */}
        <div ref={setLeftPane} style={{ position: "relative", flex: 1, minWidth: 0, display: "flex", flexDirection: "column", borderRight: "1px solid #2a2a2a" }}>
          <div ref={leftScrollRef} onScroll={handleLeftScroll} className="no-scrollbar" style={{ flex: 1, overflow: "auto", backgroundColor: "transparent", position: "relative" }}>
            {previewOriginal ? (
              <div style={zoomScrollStyle}>
                <div className="split-canvas-preview-frame" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", padding: "24px", boxSizing: "border-box", display: "flex", justifyContent: "center", alignItems: "center" }}>
                  <RasterPreview
                    url={previewOriginal}
                    feedbackHost={leftPane}
                    alt="Original"
                    contentScale={zoomLayout.contentScale}
                    style={rasterPreviewStyle}
                  />
                </div>
              </div>
            ) : (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%", color: "#444", fontSize: "12px" }}>Original image not found</div>
            )}
          </div>
        </div>

        {/* RIGHT PANEL: Outputs */}
        <div ref={setRightPane} style={{ position: "relative", flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
          <div ref={rightScrollRef} onScroll={handleRightScroll} className="no-scrollbar" style={{ flex: 1, overflow: "auto", backgroundColor: "rgba(255,255,255,0.02)", position: "relative" }}>
            {extendMode ? (
              <ExtendCanvas
                proxyUrl={proxyGenerated}
                rawPads={extendPads}
                onPadsChange={onExtendPadsChange}
                source={extendSource}
                onSourceLoad={onExtendSourceLoad}
                busy={extendProcessing}
              />
            ) : activeUrl && traceState === "idle" ? (
              <div style={zoomScrollStyle}>
                <div className="split-canvas-preview-frame" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", padding: "24px", boxSizing: "border-box", display: "flex", justifyContent: "center", alignItems: "center" }}>
                  {outputTab === "svg" ? (
                    <SvgPreview
                      nativeSvg
                      moving={zooming || isGrabbing}
                      url={activeUrl}
                      contentScale={zoomLayout.contentScale}
                      style={{ width: "100%", height: "100%", minWidth: 0, minHeight: 0, display: "flex", alignItems: "center", justifyContent: "center" }}
                    />
                  ) : (
                    <RasterPreview
                      url={activeUrl}
                      feedbackHost={rightPane}
                      contentScale={zoomLayout.contentScale}
                      onLoad={(image) => {
                        if (!isUpscale || !onUpscaleOutputInvalid) return;
                        try {
                          const canvas = document.createElement("canvas");
                          canvas.width = 32;
                          canvas.height = 32;
                          const context = canvas.getContext("2d", { willReadFrequently: true });
                          context.drawImage(image, 0, 0, 32, 32);
                          const pixels = context.getImageData(0, 0, 32, 32).data;
                          let brightest = 0;
                          for (let index = 0; index < pixels.length; index += 4) {
                            if (pixels[index + 3] === 0) continue;
                            brightest = Math.max(brightest, pixels[index], pixels[index + 1], pixels[index + 2]);
                          }
                          if (brightest <= 5) onUpscaleOutputInvalid();
                        } catch {
                          // The server validates the asset again before any repair;
                          // client-side sampling is only an early UI signal.
                        }
                      }}
                      alt={isUpscale ? "Output" : "Artwork"}
                      style={rasterPreviewStyle}
                    />
                  )}
                </div>
              </div>
            ) : (
              renderStatus()
            )}
          </div>
        </div>
      </div>

      <style dangerouslySetInnerHTML={{__html: `
        @keyframes spin { 100% { transform: rotate(360deg); } }
      `}} />
    </div>
  );
});


export default SplitViewCanvas;
