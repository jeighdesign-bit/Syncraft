'use client';

import { reportCooldown } from '@/lib/useRateCooldown';
import { useState, useCallback, useRef, useEffect } from 'react';
import { DEFAULT_EXTRACTION_RESOLUTION, extractionResolution as normalizeExtractionResolution, extractionCredits, extractionDisplayName, supportsExtractionResolution } from '@/lib/extractionResolution.mjs';
import { TRACE_REQUEST_TIMEOUT_MS, traceTimeoutMessage, traceConnectionMessage } from '@/lib/traceRequestPolicy.mjs';
import { waitForTraceUpscale } from '@/lib/traceUpscaleClient.mjs';
import { trackGenerationFailure, trackGenerationStart, trackGenerationSuccess } from '@/lib/analytics.mjs';

function sessionExpiredError(label) {
  return Object.assign(new Error('Your login session expired. Please log in again.'), {
    code: 'AUTH_SESSION_EXPIRED',
    label,
  });
}

/**
 * useTraceExecution — Manages the full 3-step AI pipeline execution.
 *
 * KEY DESIGN DECISIONS:
 * 1. `consoleRef` is a DOM ref passed to PropertiesPanel. logToConsole() writes
 *    directly to the DOM — zero React re-renders per log line during AI runs.
 * 2. `nodeErrors` keeps failures associated with their pipeline stage so saved
 *    output from earlier stages remains available.
 * 3. Stages 2 and 3 are extracted into `runStep2And3` so they can be re-run on
 *    their own — `handleResumeFromStep2` does exactly that after Extend Design
 *    replaces the flat extract. Neither of those endpoints charges credits, so
 *    the resume path must never charge or refund.
 */
export function useTraceExecution({
  project,
  setProject,
  userCredits,
  extractionResolution = DEFAULT_EXTRACTION_RESOLUTION,
  garmentProvider = 'nano-banana',
  setUserCredits,
  supabase,
  onNoCredits,
  canEditProject = false,
}) {
  const [traceState, setTraceState] = useState('idle'); // idle | step1 | step2 | step3
  const [nodeErrors, setNodeErrors] = useState({ step1: null, step2: null, step3: null });
  const consoleRef = useRef(null); // DOM ref for the console <div>
  const upscaleRunRef = useRef(null);
  const autoResumeRef = useRef(null);
  const generationRunRef = useRef(false);
  const updateProject = useCallback(
    (update) => setProject((current) => (current?.id === project?.id ? update(current) : current)),
    [project?.id, setProject],
  );

  useEffect(
    () => () => {
      upscaleRunRef.current?.abort();
    },
    [project?.id],
  );

  // DOM-direct log write — zero React re-renders
  const logToConsole = useCallback((text, type = 'normal') => {
    const container = consoleRef.current;
    if (!container) return;

    const el = document.createElement('div');
    el.className = `console-msg${['success', 'error', 'warning'].includes(type) ? ` ${type}` : ''}`;

    // Parse [Prefix] Message pattern
    const match = text.match(/^\[(.*?)\] (.*)$/);
    if (match) {
      const badge = document.createElement('span');
      badge.className = 'console-badge';
      badge.textContent = match[1];
      el.appendChild(badge);

      const msgText = document.createElement('span');
      msgText.className = 'console-text';
      msgText.textContent = match[2];
      el.appendChild(msgText);
    } else {
      const msgText = document.createElement('span');
      msgText.className = 'console-text';
      msgText.textContent = text;
      el.appendChild(msgText);
    }

    container.appendChild(el);
    container.scrollTop = container.scrollHeight;
  }, []);

  const clearConsole = useCallback(
    (initialMsg) => {
      const container = consoleRef.current;
      if (!container) return;
      container.innerHTML = '';
      if (initialMsg) {
        logToConsole(initialMsg);
      }
    },
    [logToConsole],
  );

  const getAuthToken = useCallback(async () => {
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      return session?.access_token || null;
    } catch {
      return null;
    }
  }, [supabase]);

  /**
   * The house fetch shape: read as text, then JSON.parse in a try/catch so an
   * HTML error page or a gateway timeout still yields a usable message.
   * Throws an Error carrying `.code` (the raw server error string) so callers can
   * branch on things like INSUFFICIENT_CREDITS without matching on prose.
   */
  const postJson = useCallback(
    async (url, body, token, label, signal) => {
      let activeToken = token || (await getAuthToken());

      if (!activeToken) {
        throw sessionExpiredError(label);
      }

      const requestId = globalThis.crypto?.randomUUID?.();
      const sendRequest = async (accessToken) => {
        const controller = new AbortController();
        const timeoutMs =
          url === '/api/trace-upscale' ? (body.action === 'save' ? 170_000 : 40_000) : TRACE_REQUEST_TIMEOUT_MS;
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const res = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${accessToken}`,
              ...(requestId ? { 'Idempotency-Key': requestId } : {}),
            },
            body: JSON.stringify(body),
            signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
          });
          // Reading a streamed response can fail after headers arrive. Keep the
          // timeout and stage label active until the complete response is read.
          const rawText = await res.text();
          return { res, rawText };
        } catch (error) {
          signal?.throwIfAborted();
          if (error?.name === 'AbortError') {
            const timeoutError = new Error(traceTimeoutMessage(label));
            timeoutError.code = 'REQUEST_TIMEOUT';
            timeoutError.status = 504;
            timeoutError.label = label;
            throw timeoutError;
          }
          if (/terminated|failed to fetch|fetch failed|network|load failed/i.test(error?.message || '')) {
            const networkError = new Error(traceConnectionMessage(label));
            networkError.code = 'REQUEST_NETWORK_FAILED';
            networkError.label = label;
            throw networkError;
          }
          error.label = label;
          throw error;
        } finally {
          clearTimeout(timeoutId);
        }
      };

      let { res, rawText } = await sendRequest(activeToken);
      if (res.status === 401) {
        const { data, error } = await supabase.auth.refreshSession();
        const refreshedToken = data?.session?.access_token;
        if (error || !refreshedToken) {
          throw sessionExpiredError(label);
        }
        activeToken = refreshedToken;
        ({ res, rawText } = await sendRequest(activeToken));
      }

      if (res.status === 401) {
        throw sessionExpiredError(label);
      }

      let data;
      try {
        data = JSON.parse(rawText);
      } catch {}
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        const timedOut = res.status === 504;
        throw Object.assign(new Error(timedOut ? traceTimeoutMessage(label) : 'The server returned an unreadable response.'), {
          code: timedOut ? 'REQUEST_TIMEOUT' : 'INVALID_API_RESPONSE', status: res.status, label,
        });
      }

      if (!res.ok || data.success === false) {
        const err = new Error(data.message || data.error || `Error ${res.status}`);
        if (url !== '/api/trace-upscale') reportCooldown('trace', res, data);
        err.code = data.code || data.error;
        err.status = res.status;
        err.retryAfter = Number(data.retryAfter || res.headers?.get?.('Retry-After')) || 0;
        err.label = label;
        err.refunded = data.refunded === true;
        err.refundedCredits = typeof data.refundedCredits === 'number' ? data.refundedCredits : null;
        err.balance = typeof data.balance === 'number' ? data.balance : null;
        err.validation = data.validation;
        throw err;
      }
      return data;
    },
    [getAuthToken, supabase],
  );

  const analyzeRecovery = useCallback(async () => {
    if (!project?.id || project.trace_type !== 'universal') return null;
    const authToken = await getAuthToken();
    if (!authToken) throw new Error('You must be logged in.');
    setTraceState('step1');
    clearConsole('[Preparation] Preparing your selected crop...');
    try {
      const data = await postJson('/api/recovery/analyze', { projectId: project.id, resolution: normalizeExtractionResolution(extractionResolution) }, authToken, 'recovery-prepare');
      updateProject((prev) => ({ ...prev, recovery_analysis: data.analysis, recovery_status: 'analyzed' }));
      return data.analysis;
    } catch (error) {
      setTraceState('idle');
      throw error;
    }
  }, [project?.id, project?.trace_type, extractionResolution, getAuthToken, postJson, updateProject, clearConsole]);

  /**
   * Stages 2 and 3 against whatever `generated_image_url` currently holds.
   * Both endpoints are free, so this never touches credits.
   *
   * @param {string}  authToken
   * @param {string}  vectorColors  "auto" | "2" | "4" | "8" | "16"
   * Existing upscale status and cancellation signals let a reopened view
   * reconnect to the same saved job without submitting another one.
   * @throws on failure, having already recorded the per-node error
   */
  const runStep2And3 = useCallback(
    async ({ authToken, vectorColors, initialUpscaleStatus, existingOnly = false, signal }) => {
      const projectId = project.id;

      // ─── Step 2: Upscale ─────────────────────────────────────────────
      setTraceState('step2');
      logToConsole('[Step 2] Connecting to your Syncraft Upscale job...', 'normal');

      let data2;
      const controller = new AbortController();
      upscaleRunRef.current?.abort();
      upscaleRunRef.current = controller;
      const runSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      let lastProgressKey = '';
      try {
        try {
          data2 = await waitForTraceUpscale({
            request: (action, requestSignal) =>
              postJson('/api/trace-upscale', { projectId, action }, authToken, 'step2', requestSignal),
            signal: runSignal,
            initialStatus: initialUpscaleStatus,
            existingOnly,
            onProgress: (progress) => {
              // Show stage changes immediately and an elapsed-time update every 15s.
              const key = `${progress.status}:${Math.floor((progress.elapsedSeconds || 0) / 15)}`;
              if (key !== lastProgressKey) {
                logToConsole(`[Syncraft Upscale] ${progress.message}`, 'normal');
                lastProgressKey = key;
              }
            },
          });
          if (!data2) {
            setTraceState('idle');
            return;
          }
        } catch (e) {
          if (runSignal.aborted)
            throw Object.assign(new Error('Stopped checking the saved upscale job.'), {
              code: 'REQUEST_CANCELLED',
              label: 'step2',
            });
          setNodeErrors((prev) => ({ ...prev, step2: e.message }));
          throw e;
        }

        runSignal.throwIfAborted();
        updateProject((prev) => ({ ...prev, upscaled_image_url: data2.fileUrl }));
        logToConsole(data2.upscaleSkipped ? '[Success] Native 4K artwork ready for Syncraft Vector.' : '[Success] Syncraft Upscale complete.', 'success');

        // ─── Step 3: Vectorize ───────────────────────────────────────────
        setTraceState('step3');
        logToConsole('[Step 3] Vectorizing with Syncraft Vector...', 'normal');

        let data3;
        try {
          data3 = await postJson(
            '/api/trace-step3',
            { projectId, colors: vectorColors },
            authToken,
            'step3',
            runSignal,
          );
        } catch (e) {
          if (runSignal.aborted)
            throw Object.assign(new Error('Stopped checking the saved job.'), {
              code: 'REQUEST_CANCELLED',
              label: 'step3',
            });
          setNodeErrors((prev) => ({ ...prev, step3: e.message }));
          throw e;
        }

        runSignal.throwIfAborted();
        updateProject((prev) => ({ ...prev, svg_url: data3.svg_url }));
        logToConsole('[Success] Syncraft Vector complete.', 'success');
      } catch (error) {
        if (runSignal.aborted)
          throw Object.assign(new Error('Stopped checking the saved job.'), {
            code: 'REQUEST_CANCELLED',
            label: 'step2',
          });
        throw error;
      } finally {
        if (upscaleRunRef.current === controller) upscaleRunRef.current = null;
      }
    },
    [project?.id, updateProject, logToConsole, postJson],
  );

  // Reopening a project only attaches to an existing job. It never submits paid
  // work from a mount effect, and read-only collaborators do not trigger writes.
  useEffect(() => {
    if (
      !canEditProject ||
      !project?.generated_image_url ||
      project.generated_image_url === 'REFUNDED' ||
      project.upscaled_image_url ||
      project.svg_url ||
      project.trace_type === 'upscale'
    )
      return;
    const key = `${project.id}:${project.generated_image_url}`;
    if (autoResumeRef.current === key || traceState !== 'idle') return;
    const controller = new AbortController();
    let attached = false;
    (async () => {
      const token = await getAuthToken();
      if (!token || controller.signal.aborted) return;
      const status = await postJson(
        '/api/trace-upscale',
        { projectId: project.id, action: 'status' },
        token,
        'step2',
        controller.signal,
      );
      if (controller.signal.aborted || status.status === 'none') {
        autoResumeRef.current = key;
        return;
      }
      autoResumeRef.current = key;
      attached = true;
      logToConsole('[Syncraft Upscale] Reconnecting to your saved job...', 'normal');
      await runStep2And3({
        authToken: token,
        vectorColors: 'auto',
        initialUpscaleStatus: status,
        existingOnly: true,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setTraceState('idle');
    })().catch((error) => {
      if (controller.signal.aborted || error.code === 'REQUEST_CANCELLED') return;
      autoResumeRef.current = key;
      logToConsole(`[Syncraft Upscale] ${error.message}`, 'error');
      setTraceState('idle');
    });
    // The project can gain its saved upscale while vectorization is starting.
    // Do not cancel that continuation merely because React rerenders the project.
    return () => {
      if (!attached) controller.abort();
    };
  }, [
    canEditProject,
    project?.id,
    project?.generated_image_url,
    project?.upscaled_image_url,
    project?.svg_url,
    project?.trace_type,
    traceState,
    getAuthToken,
    postJson,
    runStep2And3,
    logToConsole,
  ]);

  const handleExecuteTrace = useCallback(
    async (vectorColors = 'auto') => {
      if (!project || traceState !== 'idle' || generationRunRef.current) return;

      const resolution = supportsExtractionResolution(project) ? normalizeExtractionResolution(extractionResolution) : DEFAULT_EXTRACTION_RESOLUTION;
      const executionCost = extractionCredits(resolution, project.trace_type);

      if (userCredits !== null && userCredits < executionCost) {
        onNoCredits?.();
        return;
      }

      // Reset per-node errors
      setNodeErrors({ step1: null, step2: null, step3: null });

      generationRunRef.current = true;

      // Fetch auth token once — used for all secure API calls in this pipeline
      const authToken = await getAuthToken();

      if (!authToken) {
        generationRunRef.current = false;
        setTraceState('idle');
        setNodeErrors((prev) => ({ ...prev, step1: 'You must be logged in to trace.' }));
        return;
      }

      trackGenerationStart({ tool: project.trace_type, credits: executionCost });
      let balanceApplied = false;

      try {
        // ─── Step 1: Extract ──────────────────────────────────────────────
        setTraceState('step1');
        clearConsole(project.trace_type === 'universal'
          ? `[Step 1] Extracting selected crop with ${extractionDisplayName(resolution)}...`
          : `[Step 1] Analyzing image with ${extractionDisplayName(resolution)}...`);

        let data1;
        try {
          data1 =
            project.trace_type === 'universal'
              ? await postJson('/api/recovery/generate', { projectId: project.id, resolution, ...(garmentProvider === 'openai' ? { garmentProvider: 'openai' } : {}) }, authToken, 'step1')
              : await postJson('/api/trace', { projectId: project.id, step: 1, resolution, ...(supportsExtractionResolution(project) && garmentProvider === 'openai' ? { garmentProvider: 'openai' } : {}) }, authToken, 'step1');
        } catch (e) {
          if (e.code === 'INSUFFICIENT_CREDITS') {
            setUserCredits(e.balance ?? userCredits);
            onNoCredits?.();
            setTraceState('idle');
            return;
          }
          setNodeErrors((prev) => ({ ...prev, step1: e.message }));
          throw e;
        }

        if (typeof data1.balanceAfter === 'number') {
          setUserCredits(data1.balanceAfter);
          balanceApplied = true;
        } else if (userCredits !== null && userCredits >= executionCost) {
          setUserCredits((prev) => prev - executionCost);
          balanceApplied = true;
        }

        logToConsole('[Step 1.5] Saving extracted image...', 'normal');
        const saveData1 = data1.alreadySaved
          ? { url: data1.fileUrl }
          : await postJson(
              '/api/save-asset',
              { projectId: project.id, step: 1, base64: data1.base64, mimeType: data1.mimeType },
              authToken,
              'save1',
            );

        updateProject((prev) => ({
          ...prev,
          generated_image_url: saveData1.url,
          upscaled_image_url: null,
          svg_url: null,
          ...(project.trace_type === 'universal'
            ? {
                recovery_status: data1.recoveryStatus === 'partial' ? 'partial' : 'validated',
                recovery_validation: data1.validation,
                recovery_analysis: data1.analysis || prev.recovery_analysis,
              }
            : {}),
        }));
        if (project.trace_type === 'universal' && data1.validation?.source_fallback) {
          logToConsole(
            `[Safe fallback] ${data1.validation.correction || 'The generated flatten could not safely replace the source artwork.'}`,
            'success',
          );
        } else if (project.trace_type === 'universal' && data1.recoveryStatus === 'partial') {
          logToConsole(`[Review] ${data1.validation?.correction || 'Check the extracted artwork against the reference before use.'}`, 'warning');
        } else {
          logToConsole(`[Success] Artwork extracted with ${extractionDisplayName(resolution)}.`, 'success');
        }

        // ─── Steps 2 & 3 ─────────────────────────────────────────────────
        await runStep2And3({ authToken, vectorColors });

        setTraceState('idle');
        trackGenerationSuccess({ tool: project.trace_type, credits: executionCost });
        return { success: true }; // Signal to page to open compare modal
      } catch (error) {
        if (error.code === 'REQUEST_CANCELLED') return { success: false };
        trackGenerationFailure({ tool: project.trace_type, reason: error.code || error.message });
        setTraceState('idle');
        if (typeof error.balance === 'number') setUserCredits(error.balance);

        const isTimeout =
          !['FOREGROUND_DETECTION_UNAVAILABLE', 'RECOVERY_NETWORK_FAILED', 'EXTRACTION_DOWNLOAD_TIMEOUT'].includes(error.code) &&
          (error.code === 'REQUEST_TIMEOUT' ||
            error.status === 504 ||
            error.message?.includes('504') ||
            error.message?.includes('Failed to fetch') ||
            /timed?\s*out|timeout|aborted due to timeout/i.test(error.message || ''));

        // Step 1 can now return an already-verified refund. Later pipeline stages
        // use the refund endpoint, which only accepts a server-recorded failure
        // tied to this project's exact charge transaction.
        if (error.refunded) {
          logToConsole(`[System] Generation failed. ${error.refundedCredits ?? executionCost} Credits have been refunded.`, 'success');
          if (typeof error.balance !== 'number' && balanceApplied) setUserCredits(prev => prev + executionCost);
        } else if (error.status !== 429 && !['ALREADY_SUBMITTED', 'RATE_LIMIT_SERVICE_UNAVAILABLE'].includes(error.code) && project.trace_type !== 'universal' && !['step2', 'save2', 'step3'].includes(error.label))
          try {
            const {
              data: { session },
            } = await supabase.auth.getSession();
            if (session) {
              const refundRes = await fetch('/api/refund', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${session.access_token}`,
                },
                body: JSON.stringify({ projectId: project.id }),
              });
              const refundData = await refundRes.json();
              if (refundData.success) {
                logToConsole(`[System] Generation failed. ${executionCost} Credits have been refunded.`, 'success');
                if (typeof refundData.balance === 'number') setUserCredits(refundData.balance);
                else if (balanceApplied) setUserCredits(prev => prev + executionCost);
              }
            }
          } catch {
            // Keep the server balance authoritative if verification cannot complete.
          }

        const displayMsg = isTimeout ? traceTimeoutMessage(error.label) : error.message;

        const isExpectedRecoveryOutcome = error.status === 429 || error.code === 'RATE_LIMIT_SERVICE_UNAVAILABLE' ||
          error.code?.startsWith('UPSCALE_') ||
          error.code?.startsWith('LOCAL_OPENAI_') ||
          error.code === 'INVALID_API_RESPONSE' ||
          error.code === 'RECOVERY_ALREADY_RUNNING' ||
          error.code === 'REQUEST_NETWORK_FAILED' ||
          error.code === 'VECTORIZE_NETWORK_FAILED' ||
          error.code === 'BACKGROUND_ONLY_VALIDATION_FAILED' ||
          error.code === 'FAL_RECOVERY_FAILED' ||
          error.code === 'FOREGROUND_MASK_NOT_FOUND' ||
          error.code === 'FOREGROUND_DETECTION_UNAVAILABLE' ||
          error.code === 'FAL_NETWORK_FAILED' ||
          error.code === 'EXTRACTION_DOWNLOAD_TIMEOUT' ||
          error.code === 'RECOVERY_NETWORK_FAILED';
        if (!isTimeout && !isExpectedRecoveryOutcome) {
          // Only surface unexpected errors to the dev overlay, not timeout noise
          console.error('[Trace Error]', error);
        }

        logToConsole(`[${error.refunded ? 'Refunded' : 'Error'}] ${displayMsg}`, 'error');
        setTraceState('idle');
        return { success: false };
      } finally {
        generationRunRef.current = false;
      }
    },
    [
      extractionResolution,
      garmentProvider,
      project,
      traceState,
      userCredits,
      setUserCredits,
      updateProject,
      supabase,
      onNoCredits,
      logToConsole,
      clearConsole,
      getAuthToken,
      postJson,
      runStep2And3,
    ],
  );

  /**
   * Re-run stages 2 and 3 against the current flat extract, without re-running
   * stage 1. Used after Extend Design replaces `generated_image_url`.
   *
   * Charges nothing and never calls /api/refund — that endpoint overwrites
   * generated_image_url with the 'REFUNDED' sentinel, which would destroy the
   * extension the user just paid for.
   */
  const handleResumeFromStep2 = useCallback(
    async (vectorColors = 'auto') => {
      if (!project || traceState !== 'idle') return { success: false };

      if (!project.generated_image_url || project.generated_image_url === 'REFUNDED') {
        logToConsole('[Error] No flat extract to process.', 'error');
        return { success: false };
      }

      // Step 1 did not re-run, so leave its badge alone.
      setNodeErrors((prev) => ({ ...prev, step2: null, step3: null }));

      const authToken = await getAuthToken();
      if (!authToken) {
        setNodeErrors((prev) => ({ ...prev, step2: 'You must be logged in.' }));
        return { success: false };
      }

      try {
        await runStep2And3({ authToken, vectorColors });
        setTraceState('idle');
        return { success: true };
      } catch (error) {
        if (error.code === 'REQUEST_CANCELLED') return { success: false };
        setTraceState('idle');
        const isTimeout =
          error.status === 504 ||
          error.code === 'REQUEST_TIMEOUT' ||
          /timeout|timed out|Failed to fetch/i.test(error.message || '');
        logToConsole(`[Error] ${isTimeout ? traceTimeoutMessage(error.label) : error.message}`, 'error');
        return { success: false };
      }
    },
    [project, traceState, getAuthToken, runStep2And3, logToConsole],
  );

  /**
   * Retry only the free vectorization stage when upscale already succeeded.
   * This avoids charging again or needlessly re-running the expensive upscale.
   */
  const handleRetryVector = useCallback(
    async (vectorColors = 'auto') => {
      if (!project?.upscaled_image_url || traceState !== 'idle') return { success: false };

      const authToken = await getAuthToken();
      if (!authToken) {
        setNodeErrors((prev) => ({ ...prev, step3: 'You must be logged in.' }));
        return { success: false };
      }

      setNodeErrors((prev) => ({ ...prev, step3: null }));
      setTraceState('step3');
      logToConsole('[Step 3] Retrying vectorization with Syncraft Vector...', 'normal');

      try {
        const data = await postJson(
          '/api/trace-step3',
          { projectId: project.id, colors: vectorColors },
          authToken,
          'step3',
        );
        updateProject((prev) => ({ ...prev, svg_url: data.svg_url }));
        logToConsole('[Success] Syncraft Vector complete.', 'success');
        return { success: true };
      } catch (error) {
        setNodeErrors((prev) => ({ ...prev, step3: error.message }));
        const timedOut = error.status === 504 || error.code === 'VECTORIZE_TIMEOUT' || error.code === 'REQUEST_TIMEOUT';
        logToConsole(
          `[Error] ${
            timedOut ? 'Vectorization timed out. Your upscale is safe—retry Syncraft Vector for free.' : error.message
          }`,
          'error',
        );
        return { success: false };
      } finally {
        setTraceState('idle');
      }
    },
    [project?.id, project?.upscaled_image_url, traceState, getAuthToken, postJson, updateProject, logToConsole],
  );

  return {
    traceState,
    nodeErrors,
    consoleRef,
    logToConsole,
    clearConsole,
    handleExecuteTrace,
    analyzeRecovery,
    handleResumeFromStep2,
    handleRetryVector,
  };
}
