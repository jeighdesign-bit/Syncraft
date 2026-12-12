/**
 * Utility function to handle API rate limits (429) and server errors (50x)
 * using exponential backoff.
 */
export async function fetchWithRetry(url, options = {}, maxRetries = 3) {
  const baseDelayMs = 1500; // Start with 1.5s delay

  if (!Number.isInteger(maxRetries) || maxRetries < 1) {
    throw new TypeError("maxRetries must be a positive integer");
  }

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetch(url, options);

      // 429 Too Many Requests is our main target for exponential backoff
      if (response.status === 429) {
        const header = response.headers?.get('Retry-After');
        const delay = header && /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header || '') - Date.now();
        await response.body?.cancel();
        throw Object.assign(new Error('Rate limit exceeded (429)'), { status: 429, delay });

      }

      // Also retry on occasional 502/503/504 errors from API providers
      if (response.status >= 502 && response.status <= 504) {
        throw new Error(`Server error (${response.status})`);
      }

      return response; // Return the successful response (or 400/401 which shouldn't be retried)
    } catch (error) {
      // Cancellation is intentional. Retrying with the same aborted signal only
      // delays the caller and can never succeed.
      if (error?.name === "AbortError" || options.signal?.aborted) throw error;

      if (attempt === maxRetries) {
        console.error(`[fetchWithRetry] Max retries (${maxRetries}) reached for ${url}`);
        throw error;
      }
      // Exponential backoff: 1.5s, 3s, 6s... plus random jitter to prevent thundering herd
      if (error.delay > 30000) throw error;
      const delayMs = Math.max(error.delay || 0, baseDelayMs * Math.pow(2, attempt - 1) + Math.random() * 500);
      console.warn(`[fetchWithRetry] Attempt ${attempt} failed: ${error.message}. Retrying in ${Math.round(delayMs)}ms...`);
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
}
