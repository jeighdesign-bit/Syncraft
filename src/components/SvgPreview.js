'use client';

import { useEffect, useRef, useState } from 'react';
import { svgPreviewUrl } from '@/lib/workspacePreview.mjs';
import GenerationLoading from './GenerationLoading';

// Keep paths out of the page DOM. Zoomable canvases let the browser paint the
// SVG at the current layout size; fixed-size comparisons use a cached bitmap.
export default function SvgPreview({ url, style, objectFit = 'contain', contentScale = 1, nativeSvg = false, moving = false }) {
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState({ source: null, ready: false, failed: false });
  const preview = svgPreviewUrl(url, { nativeSvg });
  const source = preview ? `${preview}${attempt ? `&preview_retry=${attempt}` : ''}` : null;
  const ready = status.source === source && status.ready;
  const failed = status.source === source && status.failed;
  const imageRef = useRef(null);
  const cacheRef = useRef(null);
  const showCache = nativeSvg && moving && ready && status.cached;
  // A cached image can finish before React attaches its load listener.
  function checkImage(image) {
    if (!image || ready || failed) return;
    const valid = image.naturalWidth > 0;
    setStatus({ source, ready: valid, failed: !valid });
  }
  // Paint the loaded vector once for gestures. Resizing a live SVG at every
  // wheel tick or painting newly exposed tiles can replay thousands of paths.
  useEffect(() => {
    if (!nativeSvg || !ready) return;
    const image = imageRef.current;
    const canvas = cacheRef.current;
    if (!canvas || !image?.naturalWidth || !image.naturalHeight) return;
    const prepare = () => {
      if (imageRef.current !== image || cacheRef.current !== canvas) return;
      const side = Math.min(2560, Math.max(1024, Math.ceil(Math.max(image.clientWidth, image.clientHeight) * 3)));
      const scale = side / Math.max(image.naturalWidth, image.naturalHeight);
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      try {
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        setStatus(previous => previous.source === source && previous.ready
          ? { ...previous, cached: true } : previous);
      } catch {
        // Keep using the native image when the browser cannot cache it.
      }
    };
    if (window.requestIdleCallback) {
      const id = window.requestIdleCallback(prepare, { timeout: 500 });
      return () => window.cancelIdleCallback(id);
    }
    const id = setTimeout(prepare, 0);
    return () => clearTimeout(id);
  }, [nativeSvg, ready, source]);
  useEffect(() => {
    if (!source || ready || failed) return;
    const timer = setTimeout(() => setStatus({ source, ready: false, failed: true }), 60_000);
    return () => clearTimeout(timer);
  }, [source, ready, failed]);
  if (!source) return null;
  return (
    <div
      style={{
        position: 'relative',
        ...style,
        overflow: 'hidden',
        transform: `${style?.transform || ''} scale(${contentScale})`,
        transformOrigin: 'center',
      }}
      aria-busy={!ready && !failed}
    >
      <img
        key={source}
        src={source}
        alt="SVG artwork preview"
        draggable={false}
        decoding="async"
        ref={(image) => { imageRef.current = image; if (image?.complete) checkImage(image); }}
        onLoad={(event) => checkImage(event.currentTarget)}
        onError={() => setStatus({ source, ready: false, failed: true })}
        style={{
          display: 'block',
          width: '100%',
          height: '100%',
          objectFit,
          objectPosition: 'center',
          visibility: ready && !showCache ? 'visible' : 'hidden',
        }}
      />
      {!ready && (
        <div
          role={failed ? 'alert' : 'status'}
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
            background: '#151515',
            color: '#ccc',
            fontSize: 13,
          }}
        >
          {failed ? (
            <>
              <span>Preview couldn't load. Your saved SVG is safe.</span>
              <button
                type="button"
                onClick={() => setAttempt((value) => value + 1)}
                style={{
                  minHeight: 44,
                  padding: '8px 16px',
                  border: 0,
                  borderRadius: 6,
                  background: '#d4ff59',
                  color: '#151515',
                  cursor: 'pointer',
                  pointerEvents: 'auto',
                }}
              >
                Retry preview
              </button>
            </>
          ) : (
            <GenerationLoading label="Loading SVG preview" />
          )}
        </div>
      )}
      {nativeSvg && ready && (
        <canvas
          ref={cacheRef}
          role="img"
          aria-label="SVG artwork preview"
          style={{
            position: 'absolute', inset: 0, width: '100%', height: '100%',
            objectFit, pointerEvents: 'none', visibility: showCache ? 'visible' : 'hidden',
          }}
        />
      )}
    </div>
  );
}
