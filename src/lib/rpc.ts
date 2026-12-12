import { chainByKey } from './chains.ts';
import { fetchJson, throttled, mapLimit } from './http.ts';
import { decodeEvents, keepLogs, LIFI_TOPICS } from './events.ts';
import { kvGetMany, kvOnce } from './kv.ts';
import type { ChainKey, Tx } from './types.ts';

/** Alchemy networks for chains whose tx lists come from an explorer (their RPC is enabled on the key). */
const ALCHEMY_SLUG: Record<string, string> = {
  ethereum: 'eth-mainnet', arbitrum: 'arb-mainnet', polygon: 'polygon-mainnet', optimism: 'opt-mainnet',
  sonic: 'sonic-mainnet', sei: 'sei-mainnet', mantle: 'mantle-mainnet', megaeth: 'megaeth-mainnet', arc: 'arc-mainnet'
};
const PUBLIC_RPC: Record<string, string> = { plume: 'https://rpc.plume.org' };

export function rpcUrlFor(chain: ChainKey): string | null {
  const key = process.env.ALCHEMY_API_KEY?.trim();
  const src = chainByKey(chain).source;
  const slug = src.kind === 'alchemy' ? src.slug : (ALCHEMY_SLUG[chain] ?? (src.kind === 'blockscout' ? src.fallback : undefined));
  if (slug && key) return `https://${slug}.g.alchemy.com/v2/${key}`;
  return PUBLIC_RPC[chain] ?? null;
}

/**
 * Fills tx.events from receipts, for txs that came from an explorer list (which has no logs).
 * Also corrects the fee from the receipt: explorer lists give gasUsed × gasPrice, which on OP-stack
 * chains misses the L1 data fee (about a third of an Optimism tx's cost).
 */
const MAX_RECEIPTS = 3000; // cost cap for whales (a hot wallet can send tens of thousands of txs)

export async function attachEvents(chain: ChainKey, txs: Tx[], stopAt = Infinity): Promise<void> {
  const url = rpcUrlFor(chain);
  if (!url || !txs.length) return;
  // Contract calls first: they carry the events that name apps and bridges; plain sends carry none.
  const wanted = [...txs.filter((t) => t.selector), ...txs.filter((t) => !t.selector)].slice(0, MAX_RECEIPTS);
  const chunks: Tx[][] = [];
  for (let i = 0; i < wanted.length; i += 50) chunks.push(wanted.slice(i, i + 50));
  const post = (body: unknown) =>
    throttled(`rpc:${chain}`, 40, () => fetchJson(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, { retries: 3 })).catch(() => null);
  const apply = (t: Tx, rc: any) => {
    t.events = decodeEvents(keepLogs(rc.logs));
    if (rc.gasUsed && rc.effectiveGasPrice) t.feeWei = (BigInt(rc.gasUsed) * BigInt(rc.effectiveGasPrice) + BigInt(rc.l1Fee ?? 0)).toString();
  };
  await mapLimit(chunks, 4, async (chunk) => {
    if (Date.now() > stopAt) return; // soft deadline: fees stay as the explorer reported them
    const res: any = await post(chunk.map((t, j) => ({ jsonrpc: '2.0', id: j, method: 'eth_getTransactionReceipt', params: [t.hash] })));
    for (const r of Array.isArray(res) ? res : []) if (r?.result && chunk[r.id]) apply(chunk[r.id], r.result);
  });
  // Some RPCs (e.g. Sei) reject or partially answer batches: fetch whatever is still missing one at a time.
  const missing = Date.now() > stopAt ? [] : wanted.filter((t) => t.events === undefined).slice(0, 200);
  await mapLimit(missing, 4, async (t) => {
    const r: any = await post({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [t.hash] });
    if (r?.result) apply(t, r.result);
  });
  // Pruned nodes (Sei) return no receipt at all for older txs: read LI.FI events from the explorer's log index instead.
  const cfg = chainByKey(chain);
  const pruned = Date.now() > stopAt ? [] : wanted.filter((t) => t.events === undefined && t.ok && t.block).slice(0, 25);
  if (cfg.source.kind !== 'alchemy' && pruned.length) {
    const { explorerLogsForTx } = await import('./sources/explorer.ts');
    await mapLimit(pruned, 2, async (t) => {
      t.events = decodeEvents(await explorerLogsForTx(cfg, t.block!, t.hash, LIFI_TOPICS));
    });
  }
}

/** Read-only contract call on a chain's RPC; returns raw hex or null. */
export async function ethCall(chain: ChainKey, to: string, data: string): Promise<string | null> {
  const url = rpcUrlFor(chain);
  if (!url) return null;
  const r: any = await throttled(`rpc:${chain}`, 40, () =>
    fetchJson(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to, data }, 'latest'] }) }, { retries: 2 })
  ).catch(() => null);
  return r?.result && r.result !== '0x' ? r.result : null;
}

async function rpcCall(chain: ChainKey, body: unknown): Promise<any> {
  const url = rpcUrlFor(chain);
  if (!url) throw new Error(`${chain}: no RPC`);
  return throttled(`rpc:${chain}`, 40, () =>
    fetchJson(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, { retries: 3 })
  );
}
const hex = (n: number) => '0x' + n.toString(16);

/** First block with timestamp >= ts, by binary search. Cached for good: a timestamp's block never changes. */
async function firstBlockAt(chain: ChainKey, ts: number, head: number): Promise<number> {
  return kvOnce(`tsblock:${chain}:${ts}`, async () => {
    let lo = 0, hi = head;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      const b = (await rpcCall(chain, { jsonrpc: '2.0', id: 1, method: 'eth_getBlockByNumber', params: [hex(mid), false] }))?.result;
      if (!b || parseInt(b.timestamp, 16) < ts) lo = mid + 1; // pruned early blocks count as "before"
      else hi = mid;
    }
    return lo;
  });
}

/**
 * Exact txs signed per month, from the nonce at each month boundary. Used when a chain's tx list is
 * only partly itemized (whales), so the monthly rhythm and the total stay exact anyway.
 * Returns 12 counts, or null if the chain's RPC can't answer historical nonces.
 */
export async function monthlyNonceCounts(chain: ChainKey, address: string, year: number): Promise<number[] | null> {
  try {
    const now = Math.floor(Date.now() / 1000);
    const head = parseInt((await rpcCall(chain, { jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] })).result, 16);
    // All 13 cached boundaries in one read; only missing ones are searched (and cached) one by one.
    const stamps = Array.from({ length: 13 }, (_, m) => Date.UTC(year, m, 1) / 1000);
    const cached = await kvGetMany<number>(stamps.map((ts) => `tsblock:${chain}:${ts}`));
    const bounds: (number | 'latest')[] = [];
    for (let m = 0; m <= 12; m++) {
      const ts = stamps[m];
      bounds.push(ts > now ? 'latest' : (cached[m] ?? (await firstBlockAt(chain, ts, head))));
    }
    // Nonce just before each boundary block = txs mined before that moment.
    const res: any[] = await rpcCall(
      chain,
      bounds.map((b, i) => ({ jsonrpc: '2.0', id: i, method: 'eth_getTransactionCount', params: [address, b === 'latest' ? 'latest' : hex(Math.max(0, b - 1))] }))
    );
    const byId = new Map((Array.isArray(res) ? res : []).map((r) => [r.id, r.result]));
    const n = bounds.map((_, i) => byId.get(i));
    if (n.some((v) => typeof v !== 'string')) return null;
    const c = n.map((v) => parseInt(v, 16));
    return c.slice(0, 12).map((v, i) => (bounds[i] === 'latest' ? 0 : Math.max(0, c[i + 1] - v)));
  } catch {
    return null;
  }
}
