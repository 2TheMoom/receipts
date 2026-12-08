const lastCall = new Map<string, number>();
const queues = new Map<string, Promise<unknown>>();

/** Serialize calls per key with a minimum gap, so free-tier APIs don't rate-limit us. */
export function throttled<T>(key: string, minGapMs: number, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(async () => {
    const wait = (lastCall.get(key) ?? 0) + minGapMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCall.set(key, Date.now());
    return fn();
  });
  queues.set(key, next);
  return next;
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
