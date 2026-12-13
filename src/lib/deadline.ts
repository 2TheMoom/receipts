import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * One deadline per request, seen by every fetch made on its behalf (see fetchJson), so no single slow lookup
 * can carry a scan past Vercel's 300s limit. Redis calls don't use it: the receipt must still be saved at the end.
 */
const store = new AsyncLocalStorage<number>();

export const withDeadline = <T>(at: number, fn: () => Promise<T>): Promise<T> => store.run(at, fn);
export const fetchDeadline = (): number | undefined => store.getStore();

/** Resolves to `fallback` if `p` hasn't settled by `at` (epoch ms). `p` keeps running but is no longer awaited. */
export function settleBy<T>(p: Promise<T>, at: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.catch(() => fallback),
    new Promise<T>((r) => {
      timer = setTimeout(() => r(fallback), Math.max(0, at - Date.now()));
    })
  ]).finally(() => clearTimeout(timer));
}
