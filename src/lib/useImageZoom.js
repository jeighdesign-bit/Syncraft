'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { bindPreviewWheel, zoomAt, zoomMotion } from './workspacePreview.mjs';

const FIT = { zoom: 1, x: 0, y: 0 };

// Preview-only surfaces share one transform, even when a comparison has
// multiple images. Leave the divider, labels and buttons outside the zoom.
export function useImageZoom({ source, min = 1, max = 5, step = 0.25, enabled = true, canPan = true }) {
  const host = useRef(null);
  const drag = useRef(null);
  const [view, setView] = useState(FIT);

  const zoomBy = useCallback((delta, x = 0, y = 0, bounds) => {
    if (drag.current) return;
    const box = bounds || host.current?.getBoundingClientRect();
    setView(previous => {
      const zoom = delta === 'fit' ? 1 : Math.min(max, Math.max(min, previous.zoom + delta));
      if (zoom === previous.zoom) return previous;
      const next = zoom <= 1 ? { zoom, x: 0, y: 0 } : zoomAt(previous, zoom, x, y);
      if (box) {
        const limitX = Math.max(0, (zoom - 1) * box.width / 2);
        const limitY = Math.max(0, (zoom - 1) * box.height / 2);
        next.x = Math.min(limitX, Math.max(-limitX, next.x));
        next.y = Math.min(limitY, Math.max(-limitY, next.y));
      }
      const { duration, easing } = zoomMotion(zoom - previous.zoom);
      return { ...next, transition: duration ? `transform ${duration}ms ${easing}` : 'none' };
    });
  }, [min, max]);

  useEffect(() => {
    setView(FIT);
    drag.current = null;
  }, [source]);

  useEffect(() => {
    const node = host.current;
    if (!node || !enabled || !source) return;
    return bindPreviewWheel(node, step, zoomBy);
  }, [source, enabled, step, zoomBy]);

  function end(event) {
    if (drag.current?.id === event.pointerId) drag.current = null;
  }
  const draggable = enabled && canPan && view.zoom > 1;
  const handlers = {
    ref: host,
    onDoubleClick(event) {
      if (enabled && canPan && !event.target.closest('button')) zoomBy('fit');
    },
    onPointerDown(event) {
      if (!draggable || event.button !== 0 || event.target.closest('button')) return;
      const box = (event.target.closest('figure') || host.current).getBoundingClientRect();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { id: event.pointerId, x: event.clientX - view.x, y: event.clientY - view.y,
        limitX: (view.zoom - 1) * box.width / 2, limitY: (view.zoom - 1) * box.height / 2 };
    },
    onPointerMove(event) {
      const pan = drag.current;
      if (!pan || pan.id !== event.pointerId) return;
      const x = Math.max(-pan.limitX, Math.min(pan.limitX, event.clientX - pan.x));
      const y = Math.max(-pan.limitY, Math.min(pan.limitY, event.clientY - pan.y));
      setView({ zoom: view.zoom, x, y });
    },
    onPointerUp: end, onPointerCancel: end, onLostPointerCapture: end,
  };
  return {
    handlers, zoom: view.zoom, zoomBy,
    imageStyle: {
      transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.zoom})`,
      transition: view.transition || 'none',
      cursor: draggable ? 'grab' : undefined, touchAction: draggable ? 'none' : undefined,
    },
  };
}
