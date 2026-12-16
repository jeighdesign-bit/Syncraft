'use client';

import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Eye, EyeOff, Folder, MoreHorizontal, Redo2, Undo2 } from 'lucide-react';
import { createReviewAutosave, insertHiddenLayerCopy, replayReview } from '@/lib/objectLayers/reviewAutosave.mjs';
import { BACKGROUND_DESIGN, backgroundDesignRows, canMergeDown, canonicalLayerGroup, isLayerHidden, mergeDown, moveLayerRows, sheetStackRows } from '@/lib/objectLayers/review.mjs';
import ObjectLayersSidebar from './ObjectLayersSidebar';
import ObjectLayersMenus from './ObjectLayersMenus';
import LayerEditPrompt from './LayerEditPrompt';
import LayerOptions from './LayerOptions';
import ObjectLayersCanvas from './ObjectLayersCanvas';
import { useLayerPreview, layerThumbnail } from './useLayerPreview';
import { useLayerAction } from './useLayerAction';
import styles from './ObjectLayers.module.css';

export default function ObjectLayersReview({ projectName, job, preview, sourceUrl, busy: workspaceBusy, workspaceError, editor, call, onSaved, onTool, onExport, sidebarOpen, onToggleSidebar, artworkActions, onArtworkAction }) {
  const [saveStatus, setSaveStatus] = useState('');
  const [autosave] = useState(() => {
    let storage;
    try { storage = window.localStorage; } catch { /* Sync directly if storage is disabled. */ }
    return createReviewAutosave({
      job, key: 'syncraft:layer-edits:' + job.id, storage,
      write: async (revision, rows) => (await call({ job: job.id }, {
        method: 'PATCH', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision, rows }),
      })).json(),
      read: async () => (await call({ job: job.id })).json(),
      onSaved, onStatus: setSaveStatus,
      onRebase: (base, next) => setHistory(current => ({
        ...current, entries: current.entries.map(entry => replayReview(base, entry, next)),
      })),
    });
  });
  const [history, setHistory] = useState(() => ({ entries: [autosave.rows], index: 0 }));
  const rows = history.entries[history.index];
  const [selected, setSelected] = useState(null), [editing, setEditing] = useState(null);
  const [folderOpen, setFolderOpen] = useState(true);
  const [promptLayer, setPromptLayer] = useState(null), [swap, setSwap] = useState(null);
  const layerAction = useLayerAction({ job: job.id, call, autosave, onFinished: ({ job: updated, result }, pending) => {
    const original = autosave.rows.find(row => row.ids[0] === pending.target);
    const copy = updated.review.find(row => row.ids[0] === result);
    const source = updated.review.find(row => row.ids[0] === pending.target);
    const alreadyAdded = autosave.rows.some(row => row.ids.includes(result));
    autosave.adopt(updated);
    if (!alreadyAdded && original && source && copy) {
      const before = updated.review.map(row => row === copy ? { ...row, hidden: true } : row);
      setHistory(current => {
        const entries = current.entries.slice(Math.max(0, current.index - 28), current.index)
          .map(entry => insertHiddenLayerCopy(entry, copy, original.ids.at(-1)));
        return { entries: [...entries, before, updated.review], index: entries.length + 1 };
      });
    } else {
      setHistory({ entries: [updated.review], index: 0 });
    }
    if (source && copy) setSwap({ original: pending.target, copy: result });
    setSelected(result);
  } });
  const busy = workspaceBusy || (layerAction.pending && 'Running ' + layerAction.pending.toLowerCase() + '…');
  const sheet = job.engine === 'vela';
  const stack = sheet ? sheetStackRows(rows) : rows;
  const members = sheet ? backgroundDesignRows(stack) : [];
  const linkedRows = selected === BACKGROUND_DESIGN ? members : [];
  const folderHidden = !!rows[0]?.designGroupHidden;
  const selectedRow = stack.find(row => row.ids.includes(selected));
  const target = selected === BACKGROUND_DESIGN && members.length ? BACKGROUND_DESIGN : selectedRow?.ids[0] ?? 'composition';
  const targetName = selectedRow?.name || (target === BACKGROUND_DESIGN ? target : 'Visible composition');
  const targetRows = selectedRow ? [selectedRow] : target === BACKGROUND_DESIGN ? members : stack;
  const canOpenTool = !busy && targetRows.some(row => !isLayerHidden(row, folderHidden));
  const vectorId = selectedRow?.ids.length === 1 && job.objects.find(part => part.id === selectedRow.ids[0] && part.vector)?.id;
  const retained = job.objects[0]?.retainedObjectCount || 0;
  const layerStatus = job.objects[0]?.groupedBackground
    ? 'Some artwork stayed together in Background Design.'
    : job.objects[0]?.sheetArrangement
    ? 'VELA sheet order. Drag the layers to arrange your artwork.'
    : job.objects[0]?.sourceRegistered
    ? 'This saved version uses original artwork pixels.'
    : job.objects[0]?.completeObjects && job.objects[0]?.sourceRecovered
    ? 'Objects recovered from the original artwork.'
    : job.objects[0]?.sourceRecovered
    ? 'Recovered from the original. Remaining artwork is on the base layer.'
    : retained > 0 && `${retained} ${retained === 1 ? 'element' : 'elements'} stayed on the background.`;
  const editIndex = rows.findIndex(row => row.ids[0] === editing);
  const { assets, error, retry } = useLayerPreview(preview);
  const waitingForCopy = swap && assets && !assets.pieces.has(swap.copy) &&
    stack.some(row => row.ids.includes(swap.copy) && !row.hidden);
  const membership = JSON.stringify(rows.map(row => [row.ids, row.tint]));
  const thumbnails = useMemo(() => assets ? JSON.parse(membership).map(([ids, tint]) => layerThumbnail(assets.pieces, ids, tint)) : [],
    [assets, membership]);

  useEffect(() => {
    editor.current = autosave;
    autosave.start();
    window.addEventListener('online', autosave.resume);
    return () => {
      window.removeEventListener('online', autosave.resume);
      autosave.stop();
      editor.current = null;
    };
  }, [autosave, editor]);

  function update(next) {
    if (JSON.stringify(next) === JSON.stringify(rows)) return;
    autosave.edit(next);
    const entries = history.entries.slice(Math.max(0, history.index - 29), history.index + 1);
    entries.push(autosave.rows);
    setHistory({ entries, index: entries.length - 1 });
  }
  function change(id, patch) {
    update(rows.map(row => row.ids.includes(id) ? { ...row, ...patch } : row));
  }
  function stepHistory(delta) {
    const index = history.index + delta;
    if (index < 0 || index >= history.entries.length) return;
    autosave.edit(history.entries[index]);
    setHistory({ ...history, index });
  }
  const withDraft = draft => rows.map((row, index) => index === editIndex ? draft : row);

  function renderRow(row, nested = false) {
    const index = rows.indexOf(row);
    const id = row.ids[0];
    const active = row.ids.includes(selected);
    return <li key={id} className={styles.row} data-selected={active} data-hidden={isLayerHidden(row, folderHidden)} data-nested={nested}>
      <button className={styles.layerName} title={row.name} aria-pressed={active} onClick={() => setSelected(id)}
        onDoubleClick={() => { if (!busy) setEditing(id); }}>
        <span className={styles.thumbnail}>{thumbnails[index] && <img alt="" src={thumbnails[index]} />}</span>
        <span className={styles.nameText}>{row.name}</span>
      </button>
      {active && <button className={styles.iconButton} title="Layer options" aria-label={'Options for ' + row.name} aria-haspopup="dialog" disabled={!!busy}
        onClick={() => setEditing(id)}><MoreHorizontal size={15} /></button>}
      <button className={styles.iconButton} aria-label={(row.hidden ? 'Show ' : 'Hide ') + row.name} title={row.hidden ? 'Show layer' : 'Hide layer'}
        disabled={!!busy} onClick={() => change(id, { hidden: !row.hidden })}>
        {row.hidden ? <EyeOff size={15} /> : <Eye size={15} />}</button>
    </li>;
  }

  function renderDesignFolder() {
    return <li key="design-folder">
      <div className={styles.row} data-selected={selected === BACKGROUND_DESIGN} data-hidden={folderHidden}>
        <button type="button" className={styles.iconButton} aria-expanded={folderOpen}
          aria-label={(folderOpen ? 'Collapse ' : 'Expand ') + BACKGROUND_DESIGN} onClick={() => setFolderOpen(open => !open)}>
          {folderOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>
        <button type="button" className={styles.folderName} aria-pressed={selected === BACKGROUND_DESIGN}
          title="Select folder to drag its elements together on the canvas" onClick={() => setSelected(BACKGROUND_DESIGN)}>
          <Folder size={16} /><span className={styles.nameText}>{BACKGROUND_DESIGN}</span>
        </button>
        <button type="button" className={styles.iconButton} disabled={!!busy}
          aria-label={(folderHidden ? 'Show ' : 'Hide ') + BACKGROUND_DESIGN + ' folder'}
          onClick={() => change(0, { designGroupHidden: !folderHidden })}>
          {folderHidden ? <EyeOff size={15} /> : <Eye size={15} />}
        </button>
      </div>
      {folderOpen && <ul className={styles.children}>{members.slice().reverse().map(row => renderRow(row, true))}</ul>}
    </li>;
  }

  function renderStack() {
    const topDown = stack.slice().reverse();
    if (!sheet) return topDown.map(row => renderRow(row));
    const entries = [];
    for (let index = 0; index < topDown.length;) {
      const first = topDown[index++];
      const group = canonicalLayerGroup(first);
      if (!group) { entries.push(renderRow(first)); continue; }
      const children = [first];
      while (index < topDown.length && canonicalLayerGroup(topDown[index]) === group) children.push(topDown[index++]);
      entries.push(group === BACKGROUND_DESIGN ? renderDesignFolder() : (
        <li key={'folder-' + first.ids[0]}>
          <details open className={styles.foregroundFolder}>
            <summary><ChevronRight size={13} /><Folder size={16} /><span className={styles.nameText}>{group}</span></summary>
            <ul className={styles.children}>{children.map(row => renderRow(row, true))}</ul>
          </details>
        </li>
      ));
    }
    return entries;
  }

  function selectFromCanvas(id) {
    setSelected(id);
    if (members.some(row => row.ids.includes(id))) setFolderOpen(true);
  }

  function applyTool(key, label) {
    if (!sheet || !selectedRow) return onTool(key, label, String(target));
    if (key === 'edit') setPromptLayer({ id: target, name: targetName });
    else void layerAction.run(key, label, target);
  }

  return <>
    <ObjectLayersCanvas projectName={projectName} job={job} preview={preview} sourceUrl={sourceUrl} assets={assets} error={workspaceError || error} onRetry={!workspaceError && error ? retry : undefined} rows={stack} selected={selected} linkedRows={linkedRows} onSelect={selectFromCanvas}
      busy={!!busy} opening={workspaceBusy} sidebarOpen={sidebarOpen} onToggleSidebar={onToggleSidebar}
      revealLayerId={swap?.copy}
      loadingLayer={layerAction.pending
        ? { id: layerAction.pendingTarget, label: 'Applying ' + layerAction.pending + ' to the selected layer' }
        : waitingForCopy ? { id: swap.original, label: 'Loading the new layer' } : null}
      menuControls={<ObjectLayersMenus busy={busy} ready onExport={onExport} targetName={targetName}
        layerPending={layerAction.pending} onExportVector={vectorId ? () => layerAction.download(vectorId) : undefined}
        artworkActions={artworkActions} onArtworkAction={onArtworkAction}
        onTool={canOpenTool ? applyTool : undefined} />}
      onMove={(id, x, y) => update(moveLayerRows(rows, { id, x, y }, linkedRows))}
      historyControls={<>
        <button type="button" title="Undo last layer edit" aria-label="Undo" disabled={history.index === 0 || !!busy}
          onClick={() => stepHistory(-1)}><Undo2 /></button>
        <button type="button" title="Redo layer edit" aria-label="Redo" disabled={history.index === history.entries.length - 1 || !!busy}
          onClick={() => stepHistory(1)}><Redo2 /></button>
      </>} />
    <ObjectLayersSidebar open={sidebarOpen} onToggleSidebar={onToggleSidebar} status={busy || layerAction.message || saveStatus || layerStatus}>
      {renderStack()}
    </ObjectLayersSidebar>
    {promptLayer && <LayerEditPrompt name={promptLayer.name} onClose={() => setPromptLayer(null)}
      onRun={prompt => void layerAction.run('edit', 'AI Edit', promptLayer.id, prompt)} />}
    {editIndex >= 0 && <LayerOptions row={rows[editIndex]} outputScale={preview.outputScale} hasBackdrop={!!preview.backdrop}
      canMerge={draft => canMergeDown(withDraft(draft), editIndex)} onClose={() => setEditing(null)}
      onApply={(draft, merge) => {
        const next = withDraft(draft);
        if (merge) { update(mergeDown(next, editIndex)); setSelected(rows[editIndex - 1].ids[0]); }
        else if (JSON.stringify(rows[editIndex]) !== JSON.stringify(draft)) update(next);
      }} />}
  </>;
}
