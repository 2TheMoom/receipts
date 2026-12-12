import { chainByKey } from './chains.ts';
import { fetchJson, throttled, mapLimit } from './http.ts';
import { decodeEvents, keepLogs, LIFI_TOPICS } from './events.ts';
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
export async function attachEvents(chain: ChainKey, txs: Tx[]): Promise<void> {
  const url = rpcUrlFor(chain);
  if (!url || !txs.length) return;
  const chunks: Tx[][] = [];
  for (let i = 0; i < txs.length; i += 50) chunks.push(txs.slice(i, i + 50));
  const post = (body: unknown) =>
    throttled(`rpc:${chain}`, 40, () => fetchJson(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, { retries: 3 })).catch(() => null);
  const apply = (t: Tx, rc: any) => {
    t.events = decodeEvents(keepLogs(rc.logs));
    if (rc.gasUsed && rc.effectiveGasPrice) t.feeWei = (BigInt(rc.gasUsed) * BigInt(rc.effectiveGasPrice) + BigInt(rc.l1Fee ?? 0)).toString();
  };
  await mapLimit(chunks, 4, async (chunk) => {
    const res: any = await post(chunk.map((t, j) => ({ jsonrpc: '2.0', id: j, method: 'eth_getTransactionReceipt', params: [t.hash] })));
    for (const r of Array.isArray(res) ? res : []) if (r?.result && chunk[r.id]) apply(chunk[r.id], r.result);
  });
  // Some RPCs (e.g. Sei) reject or partially answer batches: fetch whatever is still missing one at a time.
  const missing = txs.filter((t) => t.events === undefined);
  await mapLimit(missing, 4, async (t) => {
    const r: any = await post({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [t.hash] });
    if (r?.result) apply(t, r.result);
  });
  // Pruned nodes (Sei) return no receipt at all for older txs: read LI.FI events from the explorer's log index instead.
  const cfg = chainByKey(chain);
  const pruned = txs.filter((t) => t.events === undefined && t.ok && t.block).slice(0, 25);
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
