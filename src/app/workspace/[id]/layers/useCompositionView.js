'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

const FIT = { zoom: 1, x: 0, y: 0 };
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 5;

export function useCompositionView(host, gesture) {
  const [view, setView] = useState(FIT);
  const [tool, setTool] = useState('select');
  const [space, setSpace] = useState(false);
  const [panning, setPanning] = useState(false);
  const spaceHeld = useRef(false);
  const panBy = useCallback((dx, dy) => {
    setView(current => ({ ...current, x: current.x + dx, y: current.y + dy }));
  }, []);

  // Coordinates are in CSS pixels from the viewport center. Keep the artwork
  // point under the wheel stationary, even when the view is already panned.
  const zoomBy = useCallback((delta, x = 0, y = 0) => {
    if (gesture.current) return;
    setView(current => {
      const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, current.zoom + delta));
      if (zoom === current.zoom) return current;
      const ratio = zoom / current.zoom;
      return { zoom, x: x + (current.x - x) * ratio, y: y + (current.y - y) * ratio };
    });
  }, [gesture]);

  useEffect(() => {
    const node = host.current;
    function wheel(event) {
      if (!event.deltaY) return;
      event.preventDefault();
      const box = node.getBoundingClientRect();
      zoomBy(-Math.sign(event.deltaY) * 0.25, event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2);
    }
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
    node.addEventListener('wheel', wheel, { passive: false });
    window.addEventListener('keydown', keyDown);
    window.addEventListener('keyup', keyUp);
    window.addEventListener('blur', releaseSpace);
    return () => {
      node.removeEventListener('wheel', wheel);
      window.removeEventListener('keydown', keyDown);
      window.removeEventListener('keyup', keyUp);
      window.removeEventListener('blur', releaseSpace);
    };
  }, [host, zoomBy]);

  function startPan(event) {
    if (tool === 'select' && !spaceHeld.current && event.button !== 1) return false;
    event.preventDefault();
    host.current.setPointerCapture(event.pointerId);
    gesture.current = { pointer: event.pointerId, pan: true, startX: event.clientX, startY: event.clientY, x: view.x, y: view.y };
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
    view, tool, setTool, temporaryHand: space || panning,
    handCursor: tool !== 'select' || space, panning, startPan, movePan,
    endPan: () => setPanning(false),
    canZoomIn: view.zoom < MAX_ZOOM, canZoomOut: view.zoom > MIN_ZOOM,
    panBy, zoomBy, fitView: () => { if (!gesture.current) setView(FIT); },
  };
}
