import { fetchJson, throttled } from '../http.ts';
import { setChainId, type ChainConfig } from '../chains.ts';
import type { ChainData, Tx, TokenMove } from '../types.ts';

const ZERO = '0x0000000000000000000000000000000000000000';
const hex = (n: number) => '0x' + n.toString(16);

function rpcUrl(slug: string): string {
  const key = process.env.ALCHEMY_API_KEY?.trim();
  if (!key) throw new Error('ALCHEMY_API_KEY is not set');
  return `https://${slug}.g.alchemy.com/v2/${key}`;
}

async function rpc(slug: string, body: unknown): Promise<any> {
  return throttled(`alchemy:${slug}`, 40, () =>
    fetchJson(rpcUrl(slug), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, { retries: 4 })
  );
}

async function one(slug: string, method: string, params: unknown[]): Promise<any> {
  const r = await rpc(slug, { jsonrpc: '2.0', id: 1, method, params });
  if (r.error) throw new Error(`${method}: ${r.error.message}`);
  return r.result;
}

/** First block at or after ts (binary search on block timestamps). */
async function blockAt(slug: string, ts: number, head: number): Promise<number> {
  let lo = 0, hi = head;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const b = await one(slug, 'eth_getBlockByNumber', [hex(mid), false]);
    // Some chains (e.g. Sei) don't serve early blocks: treat a missing block as "before".
    if (!b || parseInt(b.timestamp, 16) < ts) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

async function transfers(slug: string, filter: Record<string, unknown>): Promise<any[]> {
  const out: any[] = [];
  let pageKey: string | undefined;
  for (let guard = 0; guard < 200; guard++) {
    const res = await one(slug, 'alchemy_getAssetTransfers', [{ ...filter, withMetadata: true, maxCount: '0x3e8', order: 'asc', ...(pageKey ? { pageKey } : {}) }]);
    out.push(...res.transfers);
    pageKey = res.pageKey;
    if (!pageKey) break;
  }
  return out;
}

export async function fetchAlchemyChain(
  cfg: ChainConfig,
  address: string,
  start: number,
  end: number,
  onNote?: (n: string) => void,
  override?: { slug: string; transfers: boolean }
): Promise<ChainData> {
  const src = override ?? (cfg.source.kind === 'alchemy' ? cfg.source : null);
  if (!src) throw new Error(`${cfg.key} has no Alchemy network`);
  const { slug } = src;
  const me = address.toLowerCase();
  const empty = (signedCount: number, partial: boolean): ChainData => ({ chain: cfg.key, signedCount, txs: [], moves: [], source: 'Alchemy', partial });

  setChainId(cfg.key, parseInt(await one(slug, 'eth_chainId', []), 16));
  const head = parseInt(await one(slug, 'eth_blockNumber', []), 16);
  const lifetime = parseInt(await one(slug, 'eth_getTransactionCount', [me, 'latest']), 16);
  if (lifetime === 0) return empty(0, false);

  const now = Math.floor(Date.now() / 1000);
  const startBlock = await blockAt(slug, start, head);
  const endBlock = end > now ? head : (await blockAt(slug, end, head)) - 1;
  const n0 = parseInt(await one(slug, 'eth_getTransactionCount', [me, hex(startBlock)]), 16);
  const n1 = end > now ? lifetime : parseInt(await one(slug, 'eth_getTransactionCount', [me, hex(endBlock)]), 16);
  const signedCount = Math.max(0, n1 - n0);
  if (signedCount === 0) return empty(0, false);
  if (!src.transfers) return empty(signedCount, true);

  const range = { fromBlock: hex(startBlock), toBlock: hex(endBlock) };
  const [outT, inT] = await Promise.all([
    transfers(slug, { ...range, fromAddress: me, category: ['external', 'erc20', 'erc721', 'erc1155'] }),
    transfers(slug, { ...range, toAddress: me, category: ['external', 'internal', 'erc20', 'erc721', 'erc1155'] }).catch(() =>
      // some networks don't index internal transfers
      transfers(slug, { ...range, toAddress: me, category: ['external', 'erc20', 'erc721', 'erc1155'] })
    )
  ]);
  const all = [...outT, ...inT];
  const tsOf = new Map<string, number>();
  const noMeta = new Map<string, string[]>(); // blockNum -> hashes, for networks that omit metadata timestamps
  for (const t of all) {
    const iso = t.metadata?.blockTimestamp;
    if (iso) tsOf.set(t.hash, Math.floor(Date.parse(iso) / 1000));
    else noMeta.set(t.blockNum, [...(noMeta.get(t.blockNum) ?? []), t.hash]);
  }
  const blocks = [...noMeta.keys()];
  for (let i = 0; i < blocks.length; i += 50) {
    const chunk = blocks.slice(i, i + 50);
    const res: any[] = await rpc(slug, chunk.map((b, j) => ({ jsonrpc: '2.0', id: j, method: 'eth_getBlockByNumber', params: [b, false] })));
    for (const r of Array.isArray(res) ? res : []) {
      const ts = r.result ? parseInt(r.result.timestamp, 16) : null;
      if (ts != null) for (const h of noMeta.get(chunk[r.id]) ?? []) tsOf.set(h, ts);
    }
  }
  for (const t of all) if (!tsOf.has(t.hash)) tsOf.set(t.hash, start); // last resort: keep it inside the period
  const hashes = [...tsOf.keys()];
  if (hashes.length > 200) onNote?.(`reading ${hashes.length} tx receipts`);

  // Batch-fetch each tx and receipt; keep only txs the wallet itself signed.
  const txs: Tx[] = [];
  for (let i = 0; i < hashes.length; i += 40) {
    const chunk = hashes.slice(i, i + 40);
    const batch = chunk.flatMap((h, j) => [
      { jsonrpc: '2.0', id: j * 2, method: 'eth_getTransactionByHash', params: [h] },
      { jsonrpc: '2.0', id: j * 2 + 1, method: 'eth_getTransactionReceipt', params: [h] }
    ]);
    const res: any[] = await rpc(slug, batch);
    const byId = new Map((Array.isArray(res) ? res : []).map((r) => [r.id, r.result]));
    chunk.forEach((h, j) => {
      const tx = byId.get(j * 2);
      const rc = byId.get(j * 2 + 1);
      if (!tx || !rc || String(tx.from).toLowerCase() !== me) return;
      const fee = BigInt(rc.gasUsed ?? 0) * BigInt(rc.effectiveGasPrice ?? tx.gasPrice ?? 0) + BigInt(rc.l1Fee ?? 0);
      const input: string = tx.input ?? '0x';
      txs.push({
        chain: cfg.key,
        hash: h,
        ts: tsOf.get(h)!,
        to: tx.to ? String(tx.to).toLowerCase() : null,
        valueWei: BigInt(tx.value ?? 0).toString(),
        feeWei: fee.toString(),
        selector: input.length >= 10 ? input.slice(0, 10).toLowerCase() : null,
        method: null,
        ok: rc.status === '0x1',
        created: rc.contractAddress ? String(rc.contractAddress).toLowerCase() : null
      });
    });
    if (hashes.length > 200 && i % 400 === 0 && i > 0) onNote?.(`receipts ${Math.min(i + 40, hashes.length)}/${hashes.length}`);
  }

  const moves: TokenMove[] = [];
  for (const t of all) {
    const ts = tsOf.get(t.hash)!;
    if (ts < start || ts >= end) continue;
    const from = String(t.from).toLowerCase();
    const to = String(t.to ?? '').toLowerCase();
    const dir: TokenMove['dir'] = to === me ? 'in' : 'out';
    if (t.category === 'external' || t.category === 'internal') {
      moves.push({ chain: cfg.key, hash: t.hash, ts, token: 'native', symbol: cfg.native, kind: 'erc20', amount: Number(t.value ?? 0), dir, counterparty: dir === 'in' ? from : to, mint: false });
      continue;
    }
    const kind: TokenMove['kind'] = t.category === 'erc20' ? 'erc20' : t.category === 'erc721' ? 'erc721' : 'erc1155';
    let amount = 1;
    if (kind === 'erc20') amount = Number(t.value ?? 0);
    if (kind === 'erc1155') amount = (t.erc1155Metadata ?? []).reduce((s: number, m: any) => s + parseInt(m.value, 16), 0) || 1;
    moves.push({
      chain: cfg.key,
      hash: t.hash,
      ts,
      token: String(t.rawContract?.address ?? '').toLowerCase(),
      symbol: String(t.asset ?? '?'),
      kind,
      amount,
      dir,
      counterparty: dir === 'in' ? from : to,
      mint: from === ZERO
    });
  }

  txs.sort((a, b) => a.ts - b.ts);
  return { chain: cfg.key, signedCount, txs, moves, source: 'Alchemy', partial: txs.length < signedCount };
}
