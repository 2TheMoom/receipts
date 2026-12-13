import { fetchDeadline } from './deadline.ts';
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

/**
 * One budget for all Alchemy traffic in this process, across chains and concurrent scans, weighted by batch size.
 * Alchemy limits compute units per second per account; without this, two whale scans tripped HTTP 429 on whole chains.
 * A 429 pauses every Alchemy call briefly instead of letting each request retry into the wall at once.
 */
const ALCHEMY_CALLS_PER_SEC = 250;
const gate = { tokens: ALCHEMY_CALLS_PER_SEC, last: Date.now(), pausedUntil: 0 };
async function alchemyGate(weight: number): Promise<void> {
  const w = Math.min(weight, ALCHEMY_CALLS_PER_SEC);
  for (;;) {
    const now = Date.now();
    if (now < gate.pausedUntil) { await new Promise((r) => setTimeout(r, gate.pausedUntil - now)); continue; }
    gate.tokens = Math.min(ALCHEMY_CALLS_PER_SEC, gate.tokens + ((now - gate.last) / 1000) * ALCHEMY_CALLS_PER_SEC);
    gate.last = now;
    if (gate.tokens >= w) { gate.tokens -= w; return; }
    await new Promise((r) => setTimeout(r, Math.ceil(((w - gate.tokens) / ALCHEMY_CALLS_PER_SEC) * 1000)));
  }
}
const isAlchemy = (url: string) => url.includes('.g.alchemy.com/');

export async function fetchJson<T = any>(
  url: string,
  init: RequestInit = {},
  opts: { retries?: number; timeoutMs?: number; retryOn?: (body: any) => boolean } = {}
): Promise<T> {
  const retries = opts.retries ?? 3;
  const alchemy = isAlchemy(url);
  let weight = 1;
  if (alchemy && typeof init.body === 'string' && init.body.startsWith('[')) weight = Math.max(1, (init.body.match(/"jsonrpc"/g) ?? []).length);
  let lastErr: unknown;
  const deadline = fetchDeadline();
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (alchemy) await alchemyGate(weight);
    // Past the request's deadline, give up instead of starting (or retrying) a call that would outlive the function.
    const left = deadline === undefined ? Infinity : deadline - Date.now();
    if (left < 500) throw lastErr ?? new Error('out of time');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Math.min(opts.timeoutMs ?? 30000, left));
    try {
      const res = await fetch(url, { ...init, signal: ctrl.signal, headers: { accept: 'application/json', ...(init.headers ?? {}) } });
      const text = await res.text();
      if (res.status === 429 && alchemy) gate.pausedUntil = Math.max(gate.pausedUntil, Date.now() + 1000 * 2 ** attempt);
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}: ${text.slice(0, 120)}`);
      let body: any;
      try {
        body = JSON.parse(text);
      } catch {
        throw new Error(`Non-JSON response (HTTP ${res.status}): ${text.slice(0, 120)}`);
      }
      if (opts.retryOn && opts.retryOn(body)) throw new Error(`Retryable body: ${JSON.stringify(body).slice(0, 160)}`);
      // Alchemy throttles items inside a batch too (HTTP 200, per-item 429): pause and resend, keeping the last answer.
      if (alchemy && Array.isArray(body) && attempt < retries && body.some((x: any) => x?.error?.code === 429)) {
        gate.pausedUntil = Math.max(gate.pausedUntil, Date.now() + 1000 * 2 ** attempt);
        throw new Error('HTTP 429 inside batch');
      }
      return body as T;
    } catch (e) {
      lastErr = e;
      if (attempt < retries) await new Promise((r) => setTimeout(r, Math.min(600 * 2 ** attempt, deadline === undefined ? Infinity : Math.max(0, deadline - Date.now()))));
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
