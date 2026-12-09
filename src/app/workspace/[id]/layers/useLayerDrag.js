'use client';

import { useEffect, useRef, useState } from 'react';
import { MAX_LAYER_OFFSET } from '@/lib/objectLayers/review.mjs';

// Scroll faster as the pointer approaches the viewport edge (CSS px/second).
function edgeSpeed(pointer, start, end) {
  const margin = Math.min(40, (end - start) / 4);
  if (margin <= 0) return 0;
  const distance = pointer - Math.max(start + margin, Math.min(end - margin, pointer));
  return 650 * Math.max(-1, Math.min(1, distance / margin));
}

function offset(rowOffset, distance, scale) {
  return Math.max(-MAX_LAYER_OFFSET, Math.min(MAX_LAYER_OFFSET, (rowOffset || 0) + Math.round(distance / scale)));
}

function position(g, clientX, clientY) {
  return {
    id: g.row.ids[0],
    x: offset(g.row.x, clientX - g.startX + g.scrollX, g.scaleX),
    y: offset(g.row.y, clientY - g.startY + g.scrollY, g.scaleY),
  };
}

export function useLayerDrag(host, gesture, panBy, onMove) {
  const [drag, setDrag] = useState(null);
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  function scroll(time) {
    frame.current = 0;
    const g = gesture.current;
    if (!g || g.pan) return;
    const rect = host.current.getBoundingClientRect();
    const vx = edgeSpeed(g.clientX, rect.left, rect.right);
    const vy = edgeSpeed(g.clientY, rect.top, rect.bottom);
    if (!vx && !vy) return;
    const dt = Math.max(0, Math.min(40, time - g.lastTime)) / 1000;
    const dx = vx * dt, dy = vy * dt;
    g.lastTime = time;
    g.scrollX += dx;
    g.scrollY += dy;
    panBy(-dx, -dy);
    setDrag(position(g, g.clientX, g.clientY));
    frame.current = requestAnimationFrame(scroll);
  }
  function begin(e, row, scaleX, scaleY) {
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current = { pointer: e.pointerId, row, scaleX, scaleY,
      startX: e.clientX, startY: e.clientY, scrollX: 0, scrollY: 0 };
  }
  function move(e) {
    const g = gesture.current;
    g.clientX = e.clientX;
    g.clientY = e.clientY;
    setDrag(position(g, e.clientX, e.clientY));
    if (!frame.current) {
      g.lastTime = performance.now();
      frame.current = requestAnimationFrame(scroll);
    }
  }
  function finish(e) {
    const g = gesture.current;
    const next = position(g, e.clientX, e.clientY);
    if (next.x !== (g.row.x || 0) || next.y !== (g.row.y || 0)) onMove(next.id, next.x, next.y);
  }
  function clear() {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    setDrag(null);
  }
  return { drag, begin, move, finish, clear };
}
