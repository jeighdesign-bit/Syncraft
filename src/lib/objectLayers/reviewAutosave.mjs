import { validateReview } from './review.mjs';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const byId = rows => new Map(rows.flatMap(row => row.ids.map(id => [id, row])));

// Replay only the local field edits and merge/undo boundaries over a newer
// revision. Other layers and newly introduced objects keep their server values.
export function replayReview(base, local, remote) {
  if (same(base, remote)) return local;
  if (same(base, local)) return remote;
  const before = byId(base), after = byId(local), result = [];
  for (const row of remote) for (const id of row.ids) {
    const old = before.get(id), edit = after.get(id);
    const boundaryChanged = old && edit && (old.ids[0] === id) !== (edit.ids[0] === id);
    const startsRow = boundaryChanged ? edit.ids[0] === id : row.ids[0] === id;
    if (!startsRow && result.length && !result.at(-1).ids.includes(0)) {
      result.at(-1).ids.push(id);
      continue;
    }
    const next = { ...row, ids: [id] };
    if (old && edit) for (const key of new Set([...Object.keys(old), ...Object.keys(edit)])) {
      if (key === 'ids' || old[key] === edit[key]) continue;
      if (edit[key] === undefined) delete next[key];
      else next[key] = edit[key];
    }
    result.push(next);
  }
  return result;
}

export function insertHiddenLayerCopy(rows, copy, anchor) {
  const index = rows.findIndex(row => row.ids.includes(anchor));
  if (index === -1) return rows;
  const row = rows[index], boundary = row.ids.indexOf(anchor) + 1;
  const tail = row.ids.slice(boundary);
  return rows.toSpliced(index, 1, { ...row, ids: row.ids.slice(0, boundary) }, { ...copy, hidden: true },
    ...(tail.length ? [{ ...row, ids: tail }] : []));
}

export function createReviewAutosave({ job, key, storage, write, read, onSaved, onRebase, onStatus }) {
  let confirmed = job, rows = job.review, sent = null, pendingRequest, timer, active = false;
  let lastDraft, owner, failures = 0;
  // Record the pending write too. Undoing to the original layout while a
  // previous PATCH is in flight must survive a refresh in either order.
  try {
    lastDraft = storage.getItem(key);
    const draft = JSON.parse(lastDraft);
    if (draft) {
      const applied = draft.sent && same(draft.sent, job.review);
      rows = validateReview(replayReview(applied ? draft.sent : draft.base, draft.rows, job.review), job.objects);
      if (draft.revision === job.revision && draft.sent) sent = validateReview(draft.sent, job.objects);
    }
  } catch { /* Storage may be unavailable or from an expired artwork version. */ }

  function remember() {
    try {
      if (!sent && same(rows, confirmed.review)) {
        if (lastDraft && storage.getItem(key) === lastDraft) storage.removeItem(key);
        lastDraft = null;
      } else {
        owner ??= crypto.randomUUID();
        lastDraft = JSON.stringify({ owner, revision: confirmed.revision, base: confirmed.review, rows, sent });
        storage.setItem(key, lastDraft);
      }
    } catch { /* The authenticated PATCH still runs when browser storage is full. */ }
  }

  async function drain() {
    while (sent || !same(rows, confirmed.review)) {
      sent ??= rows;
      remember();
      const previous = confirmed;
      let ancestor = sent;
      try {
        confirmed = await write(previous.revision, sent);
      } catch (error) {
        if (error.status !== 409) throw error;
        confirmed = await read();
        if (confirmed.revision === previous.revision) throw error;
        if (!same(confirmed.review, sent)) ancestor = previous.review;
      }
      const latest = validateReview(replayReview(ancestor, rows, confirmed.review), confirmed.objects);
      if (active && !same(ancestor, confirmed.review)) onRebase(ancestor, confirmed.review);
      rows = latest;
      sent = null;
      failures = 0;
      // Browser Back can unmount the editor between two writes. Finish the
      // queue unless a reopened editor has already taken over its draft.
      if (!active) {
        try { if (storage && storage.getItem(key) !== lastDraft) return confirmed; } catch { /* Continue syncing. */ }
      }
      remember();
      if (active) onSaved(confirmed);
    }
    return confirmed;
  }

  function flush() {
    clearTimeout(timer);
    if (pendingRequest) return pendingRequest;
    if (!sent && same(rows, confirmed.review)) return Promise.resolve(confirmed);
    if (active) onStatus('Saving…');
    pendingRequest = drain().then(result => {
      if (active) onStatus('');
      return result;
    }).catch(error => {
      if (active) {
        onStatus('Couldn’t sync layer edits. Retrying automatically.');
        timer = setTimeout(resume, Math.min(30000, 1000 * 2 ** Math.min(failures++, 5)));
      }
      throw error;
    }).finally(() => { pendingRequest = null; });
    return pendingRequest;
  }
  function resume() { void flush().catch(() => {}); }

  return {
    get rows() { return rows; },
    get pending() { return !!pendingRequest || !!sent || !same(rows, confirmed.review); },
    adopt(next) {
      if (this.pending || next.id !== confirmed.id || next.revision < confirmed.revision)
        throw new Error('Could not open the saved layer copy. Reload this artwork to see it.');
      confirmed = next;
      rows = next.review;
      remember();
      if (active) onSaved(next);
    },
    edit(next) {
      rows = validateReview(next, confirmed.objects);
      remember();
      resume();
    },
    async leave() {
      try { await flush(); } catch (error) {
        let recoverable = false;
        try { recoverable = !!lastDraft && storage.getItem(key) === lastDraft; } catch { /* Storage unavailable. */ }
        if (!recoverable) throw error;
      }
    },
    flush, resume,
    start() { active = true; remember(); resume(); },
    stop() { active = false; clearTimeout(timer); },
  };
}
