import { chainByKey } from './chains.ts';
import { fetchJson, throttled, mapLimit } from './http.ts';
import { decodeEvents, keepLogs } from './events.ts';
import type { ChainKey, Tx } from './types.ts';

/** Alchemy networks for chains whose tx lists come from an explorer (their RPC is enabled on the key). */
const ALCHEMY_SLUG: Record<string, string> = {
  ethereum: 'eth-mainnet', arbitrum: 'arb-mainnet', polygon: 'polygon-mainnet', optimism: 'opt-mainnet',
  sonic: 'sonic-mainnet', sei: 'sei-mainnet', mantle: 'mantle-mainnet', megaeth: 'megaeth-mainnet'
};
const PUBLIC_RPC: Record<string, string> = { plume: 'https://rpc.plume.org' };

export function rpcUrlFor(chain: ChainKey): string | null {
  const key = process.env.ALCHEMY_API_KEY?.trim();
  const src = chainByKey(chain).source;
  const slug = src.kind === 'alchemy' ? src.slug : ALCHEMY_SLUG[chain];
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
  await mapLimit(chunks, 4, async (chunk) => {
    const body = chunk.map((t, j) => ({ jsonrpc: '2.0', id: j, method: 'eth_getTransactionReceipt', params: [t.hash] }));
    const res: any = await throttled(`rpc:${chain}`, 40, () =>
      fetchJson(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, { retries: 3 })
    ).catch(() => null);
    for (const r of Array.isArray(res) ? res : []) {
      const rc = r?.result;
      const t = rc ? chunk[r.id] : null;
      if (!rc || !t) continue;
      t.events = decodeEvents(keepLogs(rc.logs));
      if (rc.gasUsed && rc.effectiveGasPrice) t.feeWei = (BigInt(rc.gasUsed) * BigInt(rc.effectiveGasPrice) + BigInt(rc.l1Fee ?? 0)).toString();
    }
  });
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
