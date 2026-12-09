'use client';

import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { MAX_LAYER_OFFSET } from '@/lib/objectLayers/review.mjs';
import styles from './ObjectLayers.module.css';

export default function LayerOptions({ row, outputScale = 1, hasBackdrop, canMerge, onApply, onClose }) {
  const dialog = useRef(null);
  const [draft, setDraft] = useState(row);
  const set = patch => setDraft(current => ({ ...current, ...patch }));

  useEffect(() => { dialog.current.showModal(); }, []);

  function submit(event) {
    event.preventDefault();
    const next = { ...draft, name: draft.name.trim(), group: draft.group.trim() };
    if (next.x === '') next.x = 0;
    if (next.y === '') next.y = 0;
    if (!next.name) return;
    onApply(next, event.nativeEvent.submitter?.value === 'merge');
    dialog.current.close();
  }

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="layer-options-title" onClose={onClose}>
    <form onSubmit={submit}>
      <div className={styles.dialogHeader}>
        <h2 id="layer-options-title">Layer options</h2>
        <button type="button" className={styles.iconButton} aria-label="Close layer options" onClick={() => dialog.current.close()}><X size={16} /></button>
      </div>
      <label>Layer name<input autoFocus required maxLength={80} value={draft.name} onChange={e => set({ name: e.target.value })} /></label>
      {!row.ids.includes(0) && !row.baseVariant && <label>PSD folder<input maxLength={80} value={draft.group} onChange={e => set({ group: e.target.value })} /></label>}
      <details className={styles.advanced}>
        <summary>More options</summary>
        <div className={styles.coords}>
          {['x', 'y'].map(axis =>
            <label key={axis}>{axis.toUpperCase()} offset ({outputScale > 1 ? 'source px' : 'px'})<input type="number" step="1" min={-MAX_LAYER_OFFSET} max={MAX_LAYER_OFFSET}
              value={draft[axis] ?? 0} onChange={e => set({ [axis]: e.target.value === '' ? '' : Number(e.target.value) })}
              onBlur={() => { if (draft[axis] === '') set({ [axis]: 0 }); }} /></label>)}
        </div>
        <div className={styles.tint}>
          <label className={styles.check}><input type="checkbox" checked={!!draft.tint}
            onChange={e => set({ tint: e.target.checked ? '#00aadc' : null })} /> Tint layer</label>
          {draft.tint && <input type="color" aria-label="Layer tint color" value={draft.tint} onChange={e => set({ tint: e.target.value })} />}
        </div>
        {hasBackdrop && !row.ids.includes(0) && <label className={styles.check}><input type="checkbox" checked={draft.fill}
          onChange={e => set({ fill: e.target.checked })} /> Estimate fill behind object</label>}
      </details>
      <div className={styles.dialogActions}>
        <button type="submit" className={styles.primary} value="apply" disabled={!draft.name.trim()}>Apply</button>
        {canMerge(draft) && <button type="submit" value="merge" className={styles.secondary} disabled={!draft.name.trim()}>Merge down</button>}
      </div>
    </form>
  </dialog>;
}
