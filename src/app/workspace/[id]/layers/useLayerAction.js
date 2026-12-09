import { useEffect, useEffectEvent, useRef, useState } from 'react';

const endpoint = '/api/object-layers/tool/layer';

export function useLayerAction({ job, call, autosave, onFinished }) {
  const storageKey = 'syncraft:layer-action:' + job;
  const [operation, setOperation] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem(storageKey)); } catch { return null; }
  });
  const [starting, setStarting] = useState(null), [message, setMessage] = useState('');
  const startingRef = useRef(false);
  const finish = useEffectEvent(async (result, pending) => {
    await autosave.flush();
    onFinished(result, pending);
  });

  function remember(pending) {
    try {
      if (pending) sessionStorage.setItem(storageKey, JSON.stringify(pending));
      else sessionStorage.removeItem(storageKey);
    } catch { /* The action still runs when browser storage is unavailable. */ }
  }

  useEffect(() => {
    if (!operation) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer, missing = 0;
    const clear = error => {
      try { sessionStorage.removeItem(storageKey); } catch { /* Storage is optional. */ }
      setOperation(null);
      setMessage(error || '');
      window.dispatchEvent(new Event('syncraft:credits-updated'));
    };
    async function poll() {
      let result;
      try {
        result = await (await call({ job, operation: operation.id }, { signal }, endpoint)).json();
      } catch (error) {
        if (signal.aborted) return;
        if ((error.status === 404 && ++missing >= 4) || [400, 401, 403].includes(error.status)) {
          clear(error.message);
          return;
        }
      }
      if (signal.aborted) return;
      if (result?.state === 'failed') { clear(result.error); return; }
      if (result?.state === 'succeeded') {
        try { await finish(result, operation); }
        catch (error) { if (!signal.aborted) clear(error.message); return; }
        if (!signal.aborted) clear();
        return;
      }
      timer = setTimeout(poll, 1600);
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [call, job, operation, storageKey]);

  async function run(key, label, target, prompt) {
    if (startingRef.current || operation) return;
    startingRef.current = true;
    setStarting({ label, target });
    setMessage('');
    try {
      const saved = await autosave.flush();
      const pending = { id: crypto.randomUUID(), label, target };
      remember(pending);
      try {
        await call({ job, operation: pending.id, tool: key, target, revision: saved.revision }, {
          method: 'POST', ...(prompt ? { body: prompt } : {}),
        }, endpoint);
      } catch (error) {
        // On a transport failure the POST may have reached the server. Check
        // the receipt before allowing another paid request.
        if (error.status && error.status < 500) {
          remember(null);
          throw error;
        }
      }
      setOperation(pending);
    } catch (error) {
      setMessage(error.message);
    } finally {
      setStarting(null);
      startingRef.current = false;
    }
  }

  async function download(id) {
    try {
      const response = await call({ job, svg: id }, {}, endpoint);
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'layer-' + id + '.svg';
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { setMessage(error.message); }
  }

  const active = operation ?? starting;
  return { run, download, message, pending: active?.label, pendingTarget: active?.target };
}
