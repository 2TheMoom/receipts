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

/** DefiLlama's chain keys where they differ from ours. */
const LLAMA_CHAIN: Partial<Record<ChainKey, string>> = {
  bnb: 'bsc', avalanche: 'avax', zksync: 'era', gnosis: 'xdai', worldchain: 'wc', frax: 'fraxtal', opbnb: 'op_bnb',
  rootstock: 'rsk', plume: 'plume_mainnet', hyperevm: 'hyperliquid'
};

/**
 * Which tokens are the real thing. Spam tokens copy symbols like "USDT" or "WETH": one in vitalik.eth's wallet
 * showed a "2,110,861,000 USDT" move. A token only counts as a stablecoin (or as WETH) if DefiLlama prices that
 * exact contract like one. Returns current USD prices for the contracts DefiLlama knows (key "chain:address");
 * unknown contracts are absent. Answers are cached for 30 days.
 */
export async function knownTokenPrices(tokens: { chain: ChainKey; token: string }[]): Promise<Map<string, number>> {
  const { kvGetMany, kvSet } = await import('./kv.ts');
  const out = new Map<string, number>();
  const uniq = [...new Set(tokens.filter((t) => t.chain !== 'solana' && t.token !== 'native').map((t) => `${t.chain}:${t.token.toLowerCase()}`))];
  if (!uniq.length) return out;
  const cached = await kvGetMany<{ p: number }>(uniq.map((k) => `tokprice:${k}`));
  const todo: string[] = [];
  uniq.forEach((k, i) => (cached[i] ? cached[i]!.p > 0 && out.set(k, cached[i]!.p) : todo.push(k)));
  for (let i = 0; i < todo.length; i += 50) {
    const chunk = todo.slice(i, i + 50);
    const ids = chunk.map((k) => {
      const [chain, addr] = k.split(':') as [ChainKey, string];
      return `${LLAMA_CHAIN[chain] ?? chain}:${addr}`;
    });
    const r: any = await fetchJson(`https://coins.llama.fi/prices/current/${ids.join(',')}`, {}, { retries: 2 }).catch(() => null);
    if (!r?.coins) continue; // service down: leave uncached, so the next scan asks again
    for (let j = 0; j < chunk.length; j++) {
      const p = Number(r.coins[ids[j]]?.price) || 0;
      if (p > 0) out.set(chunk[j], p);
      await kvSet(`tokprice:${chunk[j]}`, { p }, 30 * 86400);
    }
  }
  return out;
}
