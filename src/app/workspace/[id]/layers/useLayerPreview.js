'use client';

import { useEffect, useRef, useState } from 'react';
import { tintChroma, tintPixel } from '@/lib/objectLayers/tint.mjs';

const visibleBounds = new WeakMap();

export function layerInkBounds(piece) {
  if (visibleBounds.has(piece)) return visibleBounds.get(piece);
  // Full-artboard layers can contain near-transparent specks in their margins.
  const { width, height } = piece.color;
  const { data } = piece.color.getContext('2d').getImageData(0, 0, width, height);
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0, i = 3; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      if (data[i] < 8) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = y;
    }
  }
  const bounds = right < 0 ? null : {
    left: piece.left + left, top: piece.top + top, right: piece.left + right, bottom: piece.top + bottom,
  };
  visibleBounds.set(piece, bounds);
  return bounds;
}

function surface(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  return canvas;
}

async function readSurface(source, width, height) {
  const objectUrl = source instanceof Blob ? URL.createObjectURL(source) : null;
  try {
    const image = new Image();
    image.src = objectUrl ?? source;
    await image.decode();
    const canvas = surface(width, height);
    canvas.getContext('2d', { willReadFrequently: true }).drawImage(image, 0, 0);
    return canvas;
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

async function readPlane(url, width, height) {
  const canvas = await readSurface(url, width, height);
  return { canvas, pixels: canvas.getContext('2d').getImageData(0, 0, width, height).data };
}

// Cache tight cutouts once. A drag repaints the existing surfaces without
// re-decoding the source or scanning all of its pixels on every pointer event.
async function loadLayers({ color, index, backdrop, width, height, parts, loadPart }, signal, previous) {
  if (parts) {
    const pieces = new Map();
    const concurrentLayers = 3;
    for (let offset = 0; offset < parts.length; offset += concurrentLayers) {
      signal.throwIfAborted();
      const batch = await Promise.all(parts.slice(offset, offset + concurrentLayers).map(async part => {
        const existing = previous?.pieces.get(part.id);
        if (existing && existing.left === part.left && existing.top === part.top &&
            existing.color.width === part.width && existing.color.height === part.height) return [part.id, existing];

        const source = part.url ?? await loadPart(part.id, signal);
        signal.throwIfAborted();
        const layer = await readSurface(source, part.width, part.height);
        return [part.id, { left: part.left, top: part.top, right: part.left + part.width - 1,
          bottom: part.top + part.height - 1, color: layer }];
      }));
      for (const [id, piece] of batch) pieces.set(id, piece);
    }
    return { pieces };
  }
  const [ink, map, fill] = await Promise.all([readPlane(color, width, height), readPlane(index, width, height),
    backdrop ? readPlane(backdrop, width, height) : null]);
  const pieces = new Map();
  for (let p = 0; p < width * height; p++) {
    if (!ink.pixels[p * 4 + 3]) continue;
    const id = map.pixels[p * 4], x = p % width, y = Math.floor(p / width);
    const piece = pieces.get(id) || { left: width, top: height, right: 0, bottom: 0 };
    piece.left = Math.min(piece.left, x); piece.top = Math.min(piece.top, y);
    piece.right = Math.max(piece.right, x); piece.bottom = Math.max(piece.bottom, y);
    pieces.set(id, piece);
  }
  for (const [id, piece] of pieces) {
    const { left, top, right, bottom } = piece, w = right - left + 1, h = bottom - top + 1;
    piece.color = surface(w, h);
    const ctx = piece.color.getContext('2d'), frame = ctx.createImageData(w, h);
    const patch = fill && ctx.createImageData(w, h);
    const out = new Uint32Array(frame.data.buffer), rgb = new Uint32Array(ink.pixels.buffer);
    const base = patch && new Uint32Array(patch.data.buffer), fills = fill && new Uint32Array(fill.pixels.buffer);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const p = (top + y) * width + left + x;
      if (map.pixels[p * 4] !== id) continue;
      out[y * w + x] = rgb[p];
      if (patch && ink.pixels[p * 4 + 3] === 255) base[y * w + x] = fills[p];
    }
    ctx.putImageData(frame, 0, 0);
    if (patch) { piece.fill = surface(w, h); piece.fill.getContext('2d').putImageData(patch, 0, 0); }
  }
  return { ink, map, pieces };
}

export function paintedPiece(piece, tint) {
  if (!tint) return piece.color;
  if (piece.tint === tint) return piece.tinted;
  const { width, height } = piece.color, canvas = surface(width, height);
  const ctx = canvas.getContext('2d'), ink = tintChroma(tint);
  const frame = piece.color.getContext('2d').getImageData(0, 0, width, height);
  for (let pos = 0; pos < frame.data.length; pos += 4) if (frame.data[pos + 3]) tintPixel(frame.data, pos, ink);
  ctx.putImageData(frame, 0, 0); piece.tint = tint; piece.tinted = canvas;
  return canvas;
}

export function layerThumbnail(pieces, ids, tint, size = 56) {
  const parts = ids.map(id => pieces.get(id)).filter(Boolean);
  if (!parts.length) return '';
  const left = Math.min(...parts.map(p => p.left)), top = Math.min(...parts.map(p => p.top));
  const width = Math.max(...parts.map(p => p.right)) - left + 1, height = Math.max(...parts.map(p => p.bottom)) - top + 1;
  const scale = size / Math.max(width, height), canvas = surface(size, size), ctx = canvas.getContext('2d');
  const dx = (size - width * scale) / 2, dy = (size - height * scale) / 2;
  ctx.imageSmoothingQuality = 'high';
  for (const p of parts) ctx.drawImage(paintedPiece(p, tint), dx + (p.left - left) * scale, dy + (p.top - top) * scale,
    p.color.width * scale, p.color.height * scale);
  return canvas.toDataURL('image/png');
}

export function useLayerPreview(preview) {
  const [state, setState] = useState({ assets: null, error: '' });
  const [attempt, setAttempt] = useState(0);
  const cache = useRef(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const previous = cache.current?.loader === preview.loadPart && preview.loadPart ? cache.current.assets : null;
    loadLayers(preview, signal, previous).then(assets => {
      if (!signal.aborted) {
        cache.current = { assets, loader: preview.loadPart };
        setState({ assets, error: '' });
      }
    }).catch(() => {
      if (signal.aborted) return;
      controller.abort();
      setState({ assets: null, error: 'Could not load the layer preview.' });
    });
    return () => controller.abort();
  }, [preview, attempt]);
  function retry() {
    setState(current => ({ ...current, error: '' }));
    setAttempt(current => current + 1);
  }
  return { ...state, retry };
}
