'use client';

import { useEffect, useState } from 'react';

const deadlines = new Map();
const event = 'syncraft:cooldown';

export function reportCooldown(scope, response, data) {
  if (typeof window === 'undefined' || (response.status !== 429 && data?.code !== 'RATE_LIMIT_SERVICE_UNAVAILABLE')) return;
  const seconds = Number(data?.retryAfter || response.headers?.get('Retry-After'));
  if (!(seconds > 0 && Number.isFinite(seconds))) return;
  deadlines.set(scope, Math.max(deadlines.get(scope) || 0, Date.now() + seconds * 1000));
  window.dispatchEvent(new Event(event));
}

export function useRateCooldown(scope) {
  const [remaining, setRemaining] = useState(0);
  useEffect(() => {
    let timer;
    const tick = () => {
      clearTimeout(timer);
      const left = Math.max(0, Math.ceil(((deadlines.get(scope) || 0) - Date.now()) / 1000));
      setRemaining(left);
      if (left) timer = setTimeout(tick, 1000);
    };
    tick();
    window.addEventListener(event, tick);
    return () => {
      clearTimeout(timer);
      window.removeEventListener(event, tick);
    };
  }, [scope]);
  return remaining;
}
