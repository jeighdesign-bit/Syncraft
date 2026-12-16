'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, Hand, Upload, Maximize, Minus, Plus, Redo2, Undo2 } from 'lucide-react';
import GenerationLoading from '@/components/GenerationLoading';
import SidebarToggle from '@/components/SidebarToggle';
import tabStyles from '@/components/WorkspaceTabs.module.css';
import editStyles from '../components/ArtworkEditModal.module.css';
import styles from './ObjectLayers.module.css';
import CompositionArtwork, { compositionBounds } from './CompositionArtwork';
import { useCompositionView } from './useCompositionView';
import { useLayerDrag } from './useLayerDrag';
import { layerInkBounds } from './useLayerPreview';
import { isLayerHidden, moveLayerRows } from '@/lib/objectLayers/review.mjs';

function layerBounds(rows, pieces, sx, sy) {
  if (!pieces) return null;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const row of rows) {
    const dx = Math.round((row.x || 0) * sx), dy = Math.round((row.y || 0) * sy);
    for (const id of row.ids) {
      const piece = pieces.get(id);
      const bounds = piece && layerInkBounds(piece);
      if (!bounds) continue;
      left = Math.min(left, bounds.left + dx);
      top = Math.min(top, bounds.top + dy);
      right = Math.max(right, bounds.right + 1 + dx);
      bottom = Math.max(bottom, bounds.bottom + 1 + dy);
    }
  }
  return left === Infinity ? null : { left, top, width: right - left, height: bottom - top };
}

const COMPACT_LOADER_SIZE = 64;

function compactLoaderPosition(box, viewport) {
  const left = Math.max(0, box.left), right = Math.min(viewport.width, box.left + box.width);
  const top = Math.max(0, box.top), bottom = Math.min(viewport.height, box.top + box.height);
  if (left >= right || top >= bottom) return null;
  const size = COMPACT_LOADER_SIZE, gap = 8;
  const centerOn = (start, end, extent) => Math.max(0, Math.min((start + end - size) / 2, extent - size));
  const centeredTop = centerOn(top, bottom, viewport.height);
  if (right + gap + size <= viewport.width) return { left: right + gap, top: centeredTop };
  if (left >= size + gap) return { left: left - size - gap, top: centeredTop };
  const centeredLeft = centerOn(left, right, viewport.width);
  if (bottom + gap + size <= viewport.height) return { left: centeredLeft, top: bottom + gap };
  if (top >= size + gap) return { left: centeredLeft, top: top - size - gap };
  return null;
}

export default function ObjectLayersCanvas({ projectName, preview, assets, error, onRetry, job, rows = [], selected, linkedRows, onSelect, onMove, busy, historyControls, sourceUrl, opening, onChooseArtwork, uploadControl, generationControl, generationLoading, loadingLayer, revealLayerId, menuControls, sidebarOpen, onToggleSidebar }) {
  const host = useRef(null), plane = useRef(null), gesture = useRef(null);
  const initialRows = useRef(rows);
  const revealed = useRef(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [fittedBounds, setFittedBounds] = useState(null);
  const [showOriginal, setShowOriginal] = useState(false);
  const [sourceState, setSourceState] = useState(null);
  const showingLayers = preview && assets && !showOriginal;
  const showingSource = !showingLayers && sourceUrl;
  const sourceStatus = showingSource && sourceState?.url === sourceUrl ? sourceState.status : null;
  const sourceFailed = sourceStatus === 'failed';
  const navigation = useCompositionView(host, gesture, plane);
  const { panBy } = navigation;
  const layerDrag = useLayerDrag(host, gesture, navigation.panBy, onMove);
  const canvasRows = layerDrag.drag ? moveLayerRows(rows, layerDrag.drag, linkedRows) : rows;
  const { zoom, x, y } = navigation.view;
  const previewing = navigation.tool === 'preview';
  const { width = 1, height = 1, outputScale = 1 } = preview || job || {};
  const sx = width / (job?.width || width), sy = height / (job?.height || height);
  const initialBounds = useMemo(() => assets ? compositionBounds(initialRows.current, assets.pieces, width, height, sx, sy)
    : { left: 0, top: 0, width, height }, [assets, width, height, sx, sy]);
  const frame = fittedBounds || initialBounds;
  const fit = Math.min(Math.max(1, viewport.width - 32) / frame.width, Math.max(1, viewport.height - 24) / frame.height);
  const scale = fit * zoom;
  const originX = x - (frame.left + frame.width / 2) * scale;
  const originY = y - (frame.top + frame.height / 2) * scale;
  const transform = `translate(${originX}px, ${originY}px) scale(${scale})`;
  const processingRow = !showOriginal && loadingLayer &&
    rows.find(row => row.ids.includes(loadingLayer.id) && !isLayerHidden(row, rows[0]?.designGroupHidden));
  const loadingBounds = generationLoading ? { left: 0, top: 0, width, height }
    : processingRow && layerBounds([processingRow], assets?.pieces, sx, sy);
  const toViewport = bounds => bounds && {
    left: viewport.width / 2 + originX + bounds.left * scale,
    top: viewport.height / 2 + originY + bounds.top * scale,
    width: bounds.width * scale,
    height: bounds.height * scale,
  };
  const loadingBox = toViewport(loadingBounds);
  const selection = !previewing && !showOriginal && !loadingBox && canvasRows.filter(row =>
    !isLayerHidden(row, canvasRows[0]?.designGroupHidden) &&
    (row.ids.includes(selected) || linkedRows?.some(linked => linked.ids[0] === row.ids[0])));
  const selectionBox = selection && toViewport(layerBounds(selection, assets?.pieces, sx, sy));
  const loadingBoxClass = generationLoading ? styles.loadingBox : `${styles.loadingBox} ${styles.layerLoadingBox}`;
  const compactLoading = !generationLoading && loadingBox && Math.min(loadingBox.width, loadingBox.height) < COMPACT_LOADER_SIZE;
  const compactPosition = compactLoading ? compactLoaderPosition(loadingBox, viewport) : null;
  const loadingLabel = generationLoading ? 'Processing artwork layers' : loadingLayer?.label;
  const canvasLoading = !error && !sourceFailed && (opening ||
    (preview && !showOriginal && !assets && 'Opening layers') ||
    (showingSource && !sourceStatus && 'Loading artwork') ||
    (generationLoading && !showingSource && loadingLabel));

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setViewport(entry.contentRect));
    observer.observe(host.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (revealLayerId == null || revealed.current === revealLayerId || showOriginal ||
        gesture.current || !viewport.width || !viewport.height || !assets?.pieces.has(revealLayerId)) return;
    const row = rows.find(item => item.ids.includes(revealLayerId));
    const bounds = row && layerBounds([row], assets.pieces, sx, sy);
    if (!bounds) return;
    const keepInView = (start, size, extent) => {
      const gutter = 16;
      if (size + gutter * 2 > extent) return (extent - size) / 2 - start;
      return Math.max(gutter, Math.min(start, extent - size - gutter)) - start;
    };
    const dx = keepInView(viewport.width / 2 + originX + bounds.left * scale, bounds.width * scale, viewport.width);
    const dy = keepInView(viewport.height / 2 + originY + bounds.top * scale, bounds.height * scale, viewport.height);
    revealed.current = revealLayerId;
    if (dx || dy) panBy(dx, dy);
  }, [assets, originX, originY, panBy, revealLayerId, rows, scale, showOriginal, sx, sy, viewport]);

  function fitView() {
    if (gesture.current) return;
    if (assets) setFittedBounds(compositionBounds(rows, assets.pieces, width, height, sx, sy));
    navigation.fitView();
  }

  function point(e) {
    const rect = plane.current.getBoundingClientRect();
    return { x: (e.clientX - rect.left) * job.width / rect.width, y: (e.clientY - rect.top) * job.height / rect.height };
  }
  function start(e) {
    if (gesture.current || ![0, 1].includes(e.button) || e.target.closest('button')) return;
    host.current.focus({ preventScroll: true });
    const pt = assets && !busy && !showOriginal && plane.current ? point(e) : null;
    const current = navigation.interruptZoom();
    if (navigation.startPan(e, current)) return;
    if (!pt) return;
    const targets = rows.slice().reverse();
    // A selection in the panel can be dragged even underneath another object.
    const preferred = row => linkedRows.includes(row) || (selected !== 0 && row.ids.includes(selected));
    if (selected !== null) targets.sort((a, b) => Number(preferred(b)) - Number(preferred(a)));
    for (const row of targets) {
      if (isLayerHidden(row, rows[0]?.designGroupHidden)) continue;
      const x = Math.floor(pt.x * sx) - Math.round((row.x || 0) * sx);
      const y = Math.floor(pt.y * sy) - Math.round((row.y || 0) * sy);
      if (x < 0 || x >= width || y < 0 || y >= height) continue;
      const p = (y * width + x) * 4;
      const hit = assets.map ? assets.ink.pixels[p + 3] && row.ids.includes(assets.map.pixels[p]) : row.ids.some(id => {
        const piece = assets.pieces.get(id);
        if (!piece || x < piece.left || x > piece.right || y < piece.top || y > piece.bottom) return false;
        return piece.color.getContext('2d').getImageData(x - piece.left, y - piece.top, 1, 1).data[3] > 0;
      });
      if (!hit) continue;
      if (!linkedRows.includes(row)) onSelect(row.ids[0]);
      layerDrag.begin(e, row, fit * current.zoom * sx, fit * current.zoom * sy);
      return;
    }
    onSelect(null);
  }
  function move(e) {
    if (gesture.current?.pointer !== e.pointerId) return;
    if (gesture.current.pan) navigation.movePan(e);
    else layerDrag.move(e);
  }
  function clear(e) {
    if (gesture.current?.pointer !== e.pointerId) return;
    if (gesture.current.pan) navigation.endPan();
    gesture.current = null;
    layerDrag.clear();
  }
  function finish(e) {
    if (gesture.current?.pointer !== e.pointerId) return;
    if (gesture.current.pan) navigation.movePan(e);
    else layerDrag.finish(e);
    clear(e);
  }
  return <section className={styles.stage} aria-label="Artwork canvas" data-preview={previewing}
    onKeyDown={e => {
      if (e.key !== 'Escape') return;
      if (previewing) { navigation.setTool('select'); host.current.focus({ preventScroll: true }); }
      else if (e.target === host.current && !gesture.current) onSelect?.(null);
    }}>
    <div className={styles.toolbar}>
      <div className={styles.canvasTitle}><h2>{projectName || 'Composition'}</h2></div>
      <div className={`${tabStyles.tabs} ${styles.previewLabel}`}>
        <span className={tabStyles.tab} data-current="true">Artwork Preview</span>
      </div>
      <div className={styles.canvasMeta}>
        {job && <span>{job.width * outputScale} × {job.height * outputScale} px{outputScale > 1 && ' · 2× upscale'}</span>}
        {onToggleSidebar && (!sidebarOpen || previewing) && <SidebarToggle className={styles.iconButton} controls="artwork-layers" expanded={false}
          onClick={() => {
            if (previewing) navigation.setTool('select');
            onToggleSidebar(true);
          }} />}
      </div>
    </div>
    <div className={styles.viewport} ref={host} tabIndex={0} role="region" aria-label="Composition viewport"
      aria-busy={Boolean(canvasLoading || loadingBox)}
      data-hand={navigation.handCursor} data-panning={navigation.panning}
      onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={clear} onLostPointerCapture={clear}>
      {error && <p role="alert">{error}
        {onRetry && <button type="button" className={styles.retry} onClick={onRetry}>Try again</button>}
      </p>}
      {!error && sourceFailed && <p role="alert">Could not display the artwork. Reload the workspace to retry.</p>}
      <div ref={navigation.surface} className={styles.zoomSurface}>
      {showingLayers ? <CompositionArtwork plane={plane} width={width} height={height} transform={transform}
        assets={assets} rows={canvasRows} sx={sx} sy={sy} /> :
        sourceUrl ? <img ref={plane} key={sourceUrl} className={styles.artworkPlane} src={sourceUrl} alt="Source artwork" draggable={false}
          onLoad={() => setSourceState({ url: sourceUrl, status: 'ready' })}
          onError={() => setSourceState({ url: sourceUrl, status: 'failed' })}
          style={{ width, height, transform, visibility: sourceStatus === 'ready' ? 'visible' : 'hidden' }} /> : null}
      {selectionBox && <div className={styles.selectionBox} style={selectionBox} aria-hidden="true" />}
      {!canvasLoading && loadingBox && (compactLoading ? <>
        <div className={styles.compactLoadingTarget} style={loadingBox} aria-hidden="true" />
        {compactPosition && <div className={loadingBoxClass} style={{
          ...compactPosition, width: COMPACT_LOADER_SIZE, height: COMPACT_LOADER_SIZE,
        }}>
          <GenerationLoading label={loadingLabel} />
        </div>}
      </> : <div className={loadingBoxClass} style={loadingBox}>
        <GenerationLoading label={loadingLabel} />
      </div>)}
      </div>
      {!showingLayers && !sourceUrl && !canvasLoading && !loadingBox && onChooseArtwork && <div className={styles.placeholder}>
        <button type="button" onClick={onChooseArtwork}><Upload size={16} />Choose artwork</button>
        {uploadControl && <span>or drop an image here</span>}
      </div>}
      {canvasLoading && <GenerationLoading label={canvasLoading} />}
    </div>
    <div className={`${editStyles.toolbar} ${editStyles.floatingToolbar} ${styles.toolDock}`} role="group" aria-label="Canvas tools" onClick={e => {
      if (e.detail && e.target.closest('button') && !e.target.closest('.' + styles.menuControls)) host.current.focus({ preventScroll: true });
    }}>
      <div className={`canvas-zoom ${styles.viewControls}`}>
        {uploadControl && <>
          {uploadControl}
          <span className="canvas-zoom__divider" aria-hidden="true" />
        </>}
        <button type="button" aria-label="Pan canvas" title="Toggle hand tool (hold Space to pan temporarily)" aria-pressed={navigation.tool === 'hand' || navigation.temporaryHand && !previewing}
          onClick={() => navigation.setTool(navigation.tool === 'hand' ? 'select' : 'hand')}><Hand /></button>
        <button type="button" className="canvas-zoom__fit" aria-label="Preview composition" title={previewing ? 'Return to layers' : 'Preview with layers panel hidden'} aria-pressed={previewing}
          onClick={() => navigation.setTool(previewing ? 'select' : 'preview')}><Eye /><span>Preview</span></button>
        {preview && <>
          <button type="button" className="canvas-zoom__fit" title="Show original artwork" aria-pressed={showOriginal}
            disabled={!sourceUrl} onClick={() => setShowOriginal(true)}>Original</button>
          <button type="button" className="canvas-zoom__fit" title="Show separated layers" aria-pressed={!showOriginal}
            onClick={() => setShowOriginal(false)}>Layers</button>
        </>}
        <span className="canvas-zoom__divider" aria-hidden="true" />
        {historyControls || <><button aria-label="Undo" disabled><Undo2 /></button><button aria-label="Redo" disabled><Redo2 /></button></>}
        <span className="canvas-zoom__divider" aria-hidden="true" />
        <button type="button" aria-label="Zoom out" title="Zoom out" disabled={!navigation.canZoomOut} onClick={() => navigation.zoomBy(-0.25)}><Minus /></button>
        <span className="canvas-zoom__value">{job ? Math.round(fit * sx / outputScale * zoom * 100) + '%' : '—'}</span>
        <button type="button" aria-label="Zoom in" title="Zoom in" disabled={!navigation.canZoomIn} onClick={() => navigation.zoomBy(0.25)}><Plus /></button>
        <button type="button" className="canvas-zoom__fit" aria-label="Fit view" title="Fit artwork and visible layers" onClick={fitView}><Maximize /><span>Fit</span></button>
      </div>
      <span className="canvas-zoom__divider" aria-hidden="true" />
      {menuControls}
      {generationControl && <>
        <span className="canvas-zoom__divider" aria-hidden="true" />
        {generationControl}
      </>}
    </div>
  </section>;
}
