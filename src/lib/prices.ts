import { fetchJson } from './http.ts';
import { chainByKey } from './chains.ts';
import type { ChainKey } from './types.ts';

type Series = { ts: number; price: number }[];

/** Daily prices for each gas coin, from DefiLlama (one request for all coins). */
export async function loadPrices(start: number, chains: ChainKey[]) {
  const ids = [...new Set(chains.map((c) => chainByKey(c).priceId).filter(Boolean) as string[]), 'coingecko:ethereum'];
  // One request per coin: DefiLlama fails the whole batch if any single id is unknown.
  const series = new Map<string, Series>();
  await Promise.all(
    ids.map(async (id) => {
      const r: any = await fetchJson(`https://coins.llama.fi/chart/${id}?start=${start}&span=400&period=1d`, {}, { retries: 2 }).catch(() => null);
      const p = r?.coins?.[id]?.prices;
      if (Array.isArray(p) && p.length) series.set(id, p.map((x: any) => ({ ts: x.timestamp, price: x.price })));
    })
  );
  const at = (s: Series | undefined, ts: number) => {
    if (!s?.length) return 0;
    let lo = 0, hi = s.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (s[mid].ts <= ts) lo = mid;
      else hi = mid - 1;
    }
    return s[lo].price;
  };
  return {
    /** USD price of a chain's gas coin at a time. */
    usd(chain: ChainKey, ts: number) {
      const id = chainByKey(chain).priceId;
      return id ? at(series.get(id), ts) : 0;
    },
    eth(ts: number) {
      return at(series.get('coingecko:ethereum'), ts);
    },
    missing: ids.filter((id) => !series.has(id))
  };
}

export type Prices = Awaited<ReturnType<typeof loadPrices>>;

export const STABLES = new Set(['USDC', 'USDT', 'DAI', 'USDC.E', 'USDBC', 'USDT0', 'USDS', 'PYUSD', 'FRAX', 'LUSD', 'GHO', 'USDE', 'USD₮0', 'USDGLO', 'CUSD', 'USDT.E']);
