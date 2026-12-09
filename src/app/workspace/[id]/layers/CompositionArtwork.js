'use client';

import { useLayoutEffect, useRef } from 'react';
import { paintedPiece } from './useLayerPreview';
import { isLayerHidden } from '@/lib/objectLayers/review.mjs';
import styles from './ObjectLayers.module.css';

function LayerSurface({ piece, tint, fill = false }) {
  const host = useRef(null);
  useLayoutEffect(() => {
    host.current.replaceChildren(fill ? piece.fill : paintedPiece(piece, tint));
  }, [piece, tint, fill]);
  return <div ref={host} className={styles.piece} style={{ left: piece.left, top: piece.top }} />;
}

// Each native-resolution cutout has its own surface. Moving one never grows a
// bitmap or discards pixels beyond the original document's edges.
export default function CompositionArtwork({ plane, transform, width, height, assets, rows, sx, sy }) {
  return <div ref={plane} className={styles.artworkPlane} role="img" aria-label="Assembled artwork canvas"
    style={{ width, height, transform }}>
    {assets && <>
      {rows.filter(row => row.fill).flatMap(row => row.ids.map(id => {
        const piece = assets.pieces.get(id);
        return piece?.fill && <LayerSurface key={id} piece={piece} fill />;
      }))}
      {rows.map(row => {
        if (isLayerHidden(row, rows[0]?.designGroupHidden)) return null;
        const dx = Math.round((row.x || 0) * sx), dy = Math.round((row.y || 0) * sy);
        return <div key={row.ids[0]} className={styles.layerGroup} style={{ transform: `translate(${dx}px, ${dy}px)` }}>
          {row.ids.map(id => {
            const piece = assets.pieces.get(id);
            return piece && <LayerSurface key={id} piece={piece} tint={row.tint} />;
          })}
        </div>;
      })}
    </>}
  </div>;
}

export function compositionBounds(rows, pieces, width, height, sx, sy) {
  let left = 0, top = 0, right = width, bottom = height;
  for (const row of rows) {
    if (isLayerHidden(row, rows[0]?.designGroupHidden)) continue;
    const dx = Math.round((row.x || 0) * sx), dy = Math.round((row.y || 0) * sy);
    for (const id of row.ids) {
      const piece = pieces.get(id);
      if (!piece) continue;
      left = Math.min(left, piece.left + dx); top = Math.min(top, piece.top + dy);
      right = Math.max(right, piece.right + 1 + dx); bottom = Math.max(bottom, piece.bottom + 1 + dy);
    }
  }
  return { left, top, width: right - left, height: bottom - top };
}
