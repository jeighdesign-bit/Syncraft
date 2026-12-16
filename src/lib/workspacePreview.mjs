// Previews are display-only derivatives. Editors and downloads keep their
// original, full-resolution URLs.
export function previewProxyUrl(proxyUrl) {
  if (!proxyUrl) return null;
  return `${proxyUrl}${proxyUrl.includes('?') ? '&' : '?'}preview=1`;
}

export function svgPreviewUrl(proxyUrl, { nativeSvg = false } = {}) {
  const preview = previewProxyUrl(proxyUrl);
  return preview ? `${preview}&svgPreview=${nativeSvg ? 'native' : '1'}` : null;
}

export function canvasImageUrl(proxyUrl, { fullResolution = false } = {}) {
  return fullResolution ? proxyUrl : previewProxyUrl(proxyUrl);
}

export function canvasZoomLayout(value) {
  // Fit is the minimum view; deliberate zoom-in remains available.
  const zoom = Number.isFinite(value) ? Math.min(5, Math.max(1, value)) : 1;
  return { scrollPercent: zoom * 100, contentScale: 1 };
}

export function zoomMotion(distance) {
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  return {
    duration: reduced ? 0 : Math.min(360, 210 + Math.abs(distance) * 48),
    easing: 'cubic-bezier(0.18, 0.76, 0.24, 1)',
  };
}

// Coordinates are relative to the viewport center, in CSS pixels.
export function zoomAt(view, zoom, x = 0, y = 0) {
  const ratio = zoom / view.zoom;
  return { zoom, x: x + (view.x - x) * ratio, y: y + (view.y - y) * ratio };
}

// One layout read per frame, even when a trackpad sends several wheel events.
export function bindPreviewWheel(node, step, zoomBy) {
  let frame = null;
  let delta = 0;
  let anchor;
  function wheel(event) {
    if (!event.deltaY || event.target.closest('button')) return;
    event.preventDefault();
    delta -= Math.sign(event.deltaY) * step;
    anchor = { pane: event.target.closest('figure') || node, x: event.clientX, y: event.clientY };
    if (frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      const amount = delta;
      delta = 0;
      if (!amount) return;
      const box = anchor.pane.getBoundingClientRect();
      zoomBy(amount, anchor.x - box.left - box.width / 2, anchor.y - box.top - box.height / 2, box);
    });
  }
  node.addEventListener('wheel', wheel, { passive: false });
  return () => {
    node.removeEventListener('wheel', wheel);
    if (frame !== null) cancelAnimationFrame(frame);
  };
}

export function preferredCanvasTab(project) {
  if (project?.trace_type === 'upscale') return 'generated';
  if (project?.upscaled_image_url) return 'upscaled';
  if (project?.svg_url) return 'svg';
  return 'generated';
}

export function comparePreviewLayout(originalAspect) {
  const hasAspect = Number.isFinite(originalAspect) && originalAspect > 0;
  const previewAspect = hasAspect ? originalAspect : null;
  const imageStyle = {
    position: 'absolute', inset: 0, width: '100%', height: '100%',
    objectFit: 'cover', objectPosition: 'center', pointerEvents: 'none',
  };
  return { rotateTallPreview: false, previewAspect, imageStyle };
}
