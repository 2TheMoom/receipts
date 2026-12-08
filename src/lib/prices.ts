import { fetchJson } from './http.ts';

type Series = { ts: number; price: number }[];
const memo = new Map<string, Promise<Series>>();

async function series(ids: string[], start: number): Promise<Series> {
  for (const id of ids) {
    const r: any = await fetchJson(`https://coins.llama.fi/chart/${id}?start=${start}&span=400&period=1d`, {}, { retries: 2 }).catch(() => null);
    const p = r?.coins?.[id]?.prices;
    if (Array.isArray(p) && p.length) return p.map((x: any) => ({ ts: x.timestamp, price: x.price }));
  }
  return [];
}

export function loadPrices(start: number) {
  const get = (sym: 'ETH' | 'POL') => {
    const k = `${sym}:${start}`;
    if (!memo.has(k)) memo.set(k, series(sym === 'ETH' ? ['coingecko:ethereum'] : ['coingecko:polygon-ecosystem-token', 'coingecko:matic-network'], start));
    return memo.get(k)!;
  };
  return Promise.all([get('ETH'), get('POL')]).then(([eth, pol]) => {
    const at = (s: Series, ts: number) => {
      if (!s.length) return 0;
      let lo = 0, hi = s.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (s[mid].ts <= ts) lo = mid; else hi = mid - 1;
      }
      return s[lo].price;
    };
    return {
      usd(sym: 'ETH' | 'POL', ts: number) {
        return at(sym === 'ETH' ? eth : pol, ts);
      },
      ok: eth.length > 0
    };
  });
}

export const STABLES = new Set(['USDC', 'USDT', 'DAI', 'USDC.E', 'USDBC', 'USDT0', 'USDS', 'PYUSD', 'FRAX', 'LUSD', 'GHO', 'USDE', 'USD₮0']);
