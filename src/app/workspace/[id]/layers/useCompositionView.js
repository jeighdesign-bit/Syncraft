'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { bindPreviewWheel, zoomAt, zoomMotion } from '@/lib/workspacePreview.mjs';

const FIT = { zoom: 1, x: 0, y: 0 };
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 5;

export function useCompositionView(host, gesture, plane) {
  const [view, setView] = useState(FIT);
  const [tool, setTool] = useState('select');
  const [space, setSpace] = useState(false);
  const [panning, setPanning] = useState(false);
  const spaceHeld = useRef(false);
  const surface = useRef(null);
  const pending = useRef(null);
  const animation = useRef(null);
  const target = useRef(FIT);
  useLayoutEffect(() => {
    target.current = view;
    const previous = pending.current;
    if (!previous) return;
    pending.current = null;
    animation.current?.cancel();
    animation.current = null;
    const group = surface.current;
    const after = plane.current?.getBoundingClientRect();
    if (!after?.width || !previous.rect?.width || !group?.animate) return;
    const scale = previous.rect.width / after.width;
    const box = group.getBoundingClientRect();
    const x = previous.rect.left - box.left - (after.left - box.left) * scale;
    const y = previous.rect.top - box.top - (after.top - box.top) * scale;
    const motion = zoomMotion(view.zoom - previous.zoom);
    if (!motion.duration || (x === 0 && y === 0 && scale === 1)) return;
    // The selection outline and loading bounds travel with the art. Avoid
    // rebuilding or resampling any of the layer canvases during the tween.
    animation.current = group.animate([
      { transform: `translate3d(${x}px, ${y}px, 0) scale(${scale})` },
      { transform: 'translate3d(0, 0, 0) scale(1)' },
    ], motion);
  }, [plane, view]);

  // A drag starting mid-animation must use the currently visible scale.
  function interruptZoom() {
    const active = animation.current;
    if (!active || active.playState === 'finished') return view;
    const box = host.current.getBoundingClientRect();
    const visual = surface.current.getBoundingClientRect();
    const scale = visual.width / box.width;
    const current = {
      zoom: view.zoom * scale,
      x: visual.left - box.left + (box.width / 2 + view.x) * scale - box.width / 2,
      y: visual.top - box.top + (box.height / 2 + view.y) * scale - box.height / 2,
    };
    active.cancel();
    animation.current = null;
    setView(current);
    return current;
  }
  const panBy = useCallback((dx, dy) => {
    setView(current => ({ ...current, x: current.x + dx, y: current.y + dy }));
  }, []);

  const zoomBy = useCallback((delta, x = 0, y = 0) => {
    if (gesture.current) return;
    const current = target.current;
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, current.zoom + delta));
    if (zoom === current.zoom) return;
    pending.current ??= { rect: plane.current?.getBoundingClientRect(), zoom: current.zoom };
    target.current = zoomAt(current, zoom, x, y);
    setView(target.current);
  }, [gesture, plane]);

  useEffect(() => {
    const node = host.current;
    const unbindWheel = bindPreviewWheel(node, 0.25, zoomBy);
    function releaseSpace() {
      spaceHeld.current = false;
      setSpace(false);
    }
    function keyDown(event) {
      if (event.code !== 'Space' || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
      if (event.target.closest?.('input, textarea, select, button, a, dialog, [contenteditable=true]')) return;
      if (!node.matches(':hover') && document.activeElement !== node) return;
      event.preventDefault();
      spaceHeld.current = true;
      setSpace(true);
    }
    function keyUp(event) {
      if (event.code === 'Space') releaseSpace();
    }
    window.addEventListener('keydown', keyDown);
    window.addEventListener('keyup', keyUp);
    window.addEventListener('blur', releaseSpace);
    return () => {
      unbindWheel();
      window.removeEventListener('keydown', keyDown);
      window.removeEventListener('keyup', keyUp);
      window.removeEventListener('blur', releaseSpace);
    };
  }, [host, zoomBy]);

  function startPan(event, current = view) {
    if (tool === 'select' && !spaceHeld.current && event.button !== 1) return false;
    event.preventDefault();
    host.current.setPointerCapture(event.pointerId);
    gesture.current = { pointer: event.pointerId, pan: true, startX: event.clientX, startY: event.clientY, x: current.x, y: current.y };
    setPanning(true);
    return true;
  }
  function movePan(event) {
    const pan = gesture.current;
    const x = pan.x + event.clientX - pan.startX;
    const y = pan.y + event.clientY - pan.startY;
    setView(current => ({ ...current, x, y }));
  }
  return {
    view, surface, interruptZoom, tool, setTool, temporaryHand: space || panning,
    handCursor: tool !== 'select' || space, panning, startPan, movePan,
    endPan: () => setPanning(false),
    canZoomIn: view.zoom < MAX_ZOOM, canZoomOut: view.zoom > MIN_ZOOM,
    panBy, zoomBy, fitView: () => {
      if (gesture.current) return;
      pending.current = { rect: plane.current?.getBoundingClientRect(), zoom: view.zoom };
      setView({ ...FIT });
    },
  };
}
