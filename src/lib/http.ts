const nextSlot = new Map<string, number>();
const inFlight = new Map<string, number>();
const waiters = new Map<string, (() => void)[]>();
const MAX_IN_FLIGHT = 12;

/**
 * Rate-limits calls per key: starts are spaced at least minGapMs apart and at most
 * MAX_IN_FLIGHT run at once. Calls overlap; they do not wait for the previous one to finish.
 */
export async function throttled<T>(key: string, minGapMs: number, fn: () => Promise<T>): Promise<T> {
  while ((inFlight.get(key) ?? 0) >= MAX_IN_FLIGHT) await new Promise<void>((r) => waiters.set(key, [...(waiters.get(key) ?? []), r]));
  const now = Date.now();
  const slot = Math.max(now, nextSlot.get(key) ?? 0);
  nextSlot.set(key, slot + minGapMs);
  inFlight.set(key, (inFlight.get(key) ?? 0) + 1);
  try {
    if (slot > now) await new Promise((r) => setTimeout(r, slot - now));
    return await fn();
  } finally {
    inFlight.set(key, (inFlight.get(key) ?? 1) - 1);
    const w = waiters.get(key);
    if (w?.length) w.shift()!();
  }
}

export async function fetchJson<T = any>(
  url: string,
  init: RequestInit = {},
  opts: { retries?: number; timeoutMs?: number; retryOn?: (body: any) => boolean } = {}
): Promise<T> {
  const retries = opts.retries ?? 3;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 30000);
    try {
      const res = await fetch(url, { ...init, signal: ctrl.signal, headers: { accept: 'application/json', ...(init.headers ?? {}) } });
      const text = await res.text();
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}: ${text.slice(0, 120)}`);
      let body: any;
      try {
        body = JSON.parse(text);
      } catch {
        throw new Error(`Non-JSON response (HTTP ${res.status}): ${text.slice(0, 120)}`);
      }
      if (opts.retryOn && opts.retryOn(body)) throw new Error(`Retryable body: ${JSON.stringify(body).slice(0, 160)}`);
      return body as T;
    } catch (e) {
      lastErr = e;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 600 * 2 ** attempt));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

export async function mapLimit<A, B>(items: A[], limit: number, fn: (a: A, i: number) => Promise<B>): Promise<B[]> {
  const out: B[] = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}
