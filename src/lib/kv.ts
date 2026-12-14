import fs from 'node:fs';
import path from 'node:path';

/**
 * Tiny key-value store. Uses Upstash Redis (REST) when UPSTASH_REDIS_REST_URL/TOKEN are set,
 * so cached receipts survive serverless cold starts; otherwise a JSON file under .cache/.
 */
const URL_ = process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const memory = new Map<string, { v: unknown; exp: number }>();
const FILE_DIR = path.join(process.cwd(), '.cache', 'kv');
const fileOf = (key: string) => path.join(FILE_DIR, key.replace(/[^a-z0-9._-]/gi, '_') + '.json');

async function upstash(cmd: unknown[]): Promise<any> {
  const r = await fetch(URL_!, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(cmd) });
  if (!r.ok) throw new Error(`upstash ${r.status}`);
  return (await r.json()).result;
}

/**
 * Values that never change (block numbers, contract names, deployers) are kept in this instance's memory once read,
 * so a warm server doesn't re-read them from Upstash on every scan. Receipts are not: they must stay fresh.
 */
const STABLE = /^(name|tsblock|startblock|creator|tokprice):/;
const MEMO_MS = 30 * 60 * 1000;

export async function kvGet<T>(key: string): Promise<T | null> {
  const m = memory.get(key);
  if (m && m.exp > Date.now()) return m.v as T;
  try {
    if (URL_ && TOKEN) {
      const raw = await upstash(['GET', `receipts:${key}`]);
      const v = raw ? (JSON.parse(raw) as T) : null;
      if (v !== null && STABLE.test(key)) memory.set(key, { v, exp: Date.now() + MEMO_MS });
      return v;
    }
    const f = JSON.parse(fs.readFileSync(fileOf(key), 'utf8'));
    if (f.exp > Date.now()) return f.v as T;
  } catch {}
  return null;
}

/** Adds a (fractional) amount to a counter that expires after ttlSeconds. */
export async function kvAddFloat(key: string, amount: number, ttlSeconds: number): Promise<void> {
  if (!URL_ || !TOKEN || !(amount > 0)) return;
  try {
    await upstash(['INCRBYFLOAT', `receipts:${key}`, amount.toFixed(3)]);
    await upstash(['EXPIRE', `receipts:${key}`, String(ttlSeconds)]);
  } catch {}
}

/** Several keys in one Upstash command (MGET); memory hits are served without a round trip. */
export async function kvGetMany<T>(keys: string[]): Promise<(T | null)[]> {
  const out: (T | null)[] = keys.map((k) => {
    const m = memory.get(k);
    return m && m.exp > Date.now() ? (m.v as T) : null;
  });
  const todo = keys.map((k, i) => (out[i] === null ? i : -1)).filter((i) => i >= 0);
  if (!todo.length) return out;
  if (!URL_ || !TOKEN) {
    for (const i of todo) out[i] = await kvGet<T>(keys[i]);
    return out;
  }
  try {
    const raws: (string | null)[] = await upstash(['MGET', ...todo.map((i) => `receipts:${keys[i]}`)]);
    todo.forEach((i, j) => {
      const v = raws?.[j] ? (JSON.parse(raws[j]!) as T) : null;
      out[i] = v;
      if (v !== null && STABLE.test(keys[i])) memory.set(keys[i], { v, exp: Date.now() + MEMO_MS });
    });
  } catch {}
  return out;
}

export async function kvSet(key: string, v: unknown, ttlSeconds: number): Promise<void> {
  const exp = Date.now() + ttlSeconds * 1000;
  memory.set(key, { v, exp });
  try {
    if (URL_ && TOKEN) {
      await upstash(['SET', `receipts:${key}`, JSON.stringify(v), 'EX', String(ttlSeconds)]);
      return;
    }
    fs.mkdirSync(FILE_DIR, { recursive: true });
    fs.writeFileSync(fileOf(key), JSON.stringify({ v, exp }));
  } catch {}
}

/** Memoize a value that never changes (e.g. the first block of 2026 on a chain). */
export async function kvOnce<T>(key: string, make: () => Promise<T>): Promise<T> {
  const hit = await kvGet<T>(key);
  if (hit !== null) return hit;
  const v = await make();
  await kvSet(key, v, 60 * 60 * 24 * 365);
  return v;
}

/** Atomic counter with expiry (rate limiting). */
export async function kvIncr(key: string, ttlSeconds: number): Promise<number> {
  try {
    if (URL_ && TOKEN) {
      const n = Number(await upstash(['INCR', `receipts:${key}`]));
      if (n === 1) await upstash(['EXPIRE', `receipts:${key}`, String(ttlSeconds)]);
      return n;
    }
  } catch {}
  const m = memory.get(key);
  const n = (m && m.exp > Date.now() ? Number(m.v) : 0) + 1;
  memory.set(key, { v: n, exp: m && m.exp > Date.now() ? m.exp : Date.now() + ttlSeconds * 1000 });
  return n;
}

/**
 * Shared per-second rate limit across every server instance (Upstash), e.g. Etherscan's free tier allows
 * 5 calls/s per key in total. Waits for a free slot in the current second; without Upstash it is a no-op
 * (the per-process throttle in http.ts still applies).
 */
export async function acquireSlot(key: string, perSecond: number): Promise<void> {
  if (!URL_ || !TOKEN) return;
  for (let attempt = 0; attempt < 60; attempt++) {
    const sec = Math.floor(Date.now() / 1000);
    try {
      const n = Number(await upstash(['INCR', `receipts:slot:${key}:${sec}`]));
      if (n === 1) upstash(['EXPIRE', `receipts:slot:${key}:${sec}`, '5']).catch(() => {});
      if (n <= perSecond) return;
    } catch {
      return; // store unreachable: don't block the scan
    }
    await new Promise((r) => setTimeout(r, 1000 - (Date.now() % 1000) + 10));
  }
}

/** Keeps the newest `max` entries of a short log (newest first), for reading back when diagnosing. */
export async function kvLog(key: string, entry: string, max: number, ttlSeconds: number): Promise<void> {
  if (!URL_ || !TOKEN) return;
  try {
    await upstash(['LPUSH', `receipts:${key}`, entry]);
    await upstash(['LTRIM', `receipts:${key}`, '0', String(max - 1)]);
    await upstash(['EXPIRE', `receipts:${key}`, String(ttlSeconds)]);
  } catch {}
}
