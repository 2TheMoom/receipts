import { fetchJson, throttled, mapLimit } from '../http.ts';
import { setChainId, type ChainConfig } from '../chains.ts';
import { kvOnce } from '../kv.ts';
import { decodeEvents, keepLogs } from '../events.ts';
import { baseSentTxs, cdpEnabled } from './cdp.ts';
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
  // Cost cap for whale wallets: 10 pages (10k transfers) per direction.
  for (let guard = 0; guard < 10; guard++) {
    const res = await one(slug, 'alchemy_getAssetTransfers', [{ ...filter, withMetadata: true, maxCount: '0x3e8', order: 'asc', ...(pageKey ? { pageKey } : {}) }]);
    out.push(...res.transfers);
    pageKey = res.pageKey;
    if (!pageKey) break;
  }
  return out;
}

async function readTxs(
  slug: string,
  cfg: ChainConfig,
  me: string,
  hashes: string[],
  tsOf: Map<string, number>,
  known: Map<number, number>,
  progress?: (done: number) => void
): Promise<Tx[]> {
  const out: Tx[] = [];
  const chunks: string[][] = [];
  for (let i = 0; i < hashes.length; i += 50) chunks.push(hashes.slice(i, i + 50));
  let done = 0;
  await mapLimit(chunks, 4, async (chunk) => {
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
      known.set(parseInt(tx.nonce, 16), parseInt(tx.blockNumber, 16));
      // EIP-7702: a self-sponsored authorization uses the next nonce without being a tx of its own.
      for (const a of tx.authorizationList ?? []) {
        const an = parseInt(a.nonce, 16);
        if (an === parseInt(tx.nonce, 16) + 1) known.set(an, -1); // -1: nonce used by an authorization, not a tx
      }
      const fee = BigInt(rc.gasUsed ?? 0) * BigInt(rc.effectiveGasPrice ?? tx.gasPrice ?? 0) + BigInt(rc.l1Fee ?? 0);
      const input: string = tx.input ?? '0x';
      out.push({
        chain: cfg.key,
        hash: h,
        ts: tsOf.get(h)!,
        to: tx.to ? String(tx.to).toLowerCase() : null,
        valueWei: BigInt(tx.value ?? 0).toString(),
        feeWei: fee.toString(),
        selector: input.length >= 10 ? input.slice(0, 10).toLowerCase() : null,
        method: null,
        ok: rc.status === '0x1',
        created: rc.contractAddress ? String(rc.contractAddress).toLowerCase() : null,
        events: decodeEvents(keepLogs(rc.logs))
      });
    });
    done += chunk.length;
    if (done % 500 < 50) progress?.(done);
  });
  return out;
}

async function blockTimes(slug: string, blocks: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  for (let i = 0; i < blocks.length; i += 50) {
    const chunk = blocks.slice(i, i + 50);
    const res: any[] = await rpc(slug, chunk.map((b, j) => ({ jsonrpc: '2.0', id: j, method: 'eth_getBlockByNumber', params: [hex(b), false] })));
    for (const r of Array.isArray(res) ? res : []) if (r.result) out.set(chunk[r.id], parseInt(r.result.timestamp, 16));
  }
  return out;
}

const TRACE_WINDOW = 5000; // Alchemy's trace_filter block-range cap

/**
 * Finds the wallet's txs that left no asset transfer. Known (nonce, block) pairs bound each run of
 * missing nonces; bisecting on eth_getTransactionCount narrows each run down to 5,000-block windows
 * that are then pulled with trace_filter. Windows without a missing tx are never scanned.
 */
async function fillNonceGaps(
  slug: string,
  me: string,
  startBlock: number,
  endBlock: number,
  n0: number,
  n1: number,
  known: Map<number, number>,
  onProgress: (found: number) => void
): Promise<{ hash: string; block: number }[]> {
  const count = async (b: number) => parseInt(await one(slug, 'eth_getTransactionCount', [me, hex(b)]), 16);
  // Runs of consecutive missing nonces, each bounded by the blocks of its known neighbours.
  const runs: { lo: number; hi: number; cLo: number; cHi: number }[] = [];
  let n = n0;
  while (n < n1) {
    if (known.has(n)) { n++; continue; }
    const a = n;
    while (n < n1 && !known.has(n)) n++;
    const lo = a > n0 && (known.get(a - 1) ?? -1) >= 0 ? known.get(a - 1)! : startBlock; // -1 marks an authorization nonce
    const hi = n < n1 && (known.get(n) ?? -1) >= 0 ? known.get(n)! : endBlock;
    runs.push({ lo, hi, cLo: a, cHi: n });
  }
  const hashes = new Map<string, number>();
  const windows: [number, number][] = [];
  const search = async (lo: number, hi: number, cLo: number, cHi: number): Promise<void> => {
    if (cHi <= cLo || hi < lo) return;
    if (hi - lo + 1 <= TRACE_WINDOW) { windows.push([lo, hi]); return; }
    const mid = Math.floor((lo + hi) / 2);
    const cMid = Math.min(cHi, Math.max(cLo, await count(mid)));
    await Promise.all([search(lo, mid, cLo, cMid), search(mid + 1, hi, cMid, cHi)]);
  };
  // Counts are "txs mined up to and including block b"; a run's lower bound block may hold the known neighbour.
  await mapLimit(runs, 6, (r) => search(r.lo, r.hi, r.cLo, r.cHi));
  const merged = windows.sort((a, b) => a[0] - b[0]).reduce<[number, number][]>((acc, w) => {
    const last = acc[acc.length - 1];
    if (last && w[0] <= last[1] + 1 && w[1] - last[0] < TRACE_WINDOW) last[1] = Math.max(last[1], w[1]);
    else acc.push([...w]);
    return acc;
  }, []);
  await mapLimit(merged, 6, async ([lo, hi]) => {
    const traces: any[] = await one(slug, 'trace_filter', [{ fromBlock: hex(lo), toBlock: hex(hi), fromAddress: [me] }]);
    for (const t of traces ?? []) {
      if (t.transactionHash && (!t.traceAddress || t.traceAddress.length === 0)) hashes.set(t.transactionHash, t.blockNumber);
    }
    onProgress(hashes.size);
  });
  return [...hashes.entries()].map(([hash, block]) => ({ hash, block: Number(block) }));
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
  const startBlock = await kvOnce(`startblock:${slug}:${start}`, () => blockAt(slug, start, head));
  const endBlock = end > now ? head : (await blockAt(slug, end, head)) - 1;
  const n0 = parseInt(await one(slug, 'eth_getTransactionCount', [me, hex(Math.max(0, startBlock - 1))]), 16);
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
  // Cost cap: read at most 6,000 receipts per chain (the count still comes from the nonce, so it stays exact).
  const hashes = [...tsOf.keys()].slice(0, 6000);
  if (hashes.length > 200) onNote?.(`reading ${hashes.length} tx receipts`);

  // Batch-fetch each tx and receipt; keep only txs the wallet itself signed.
  const known = new Map<number, number>(); // nonce -> block
  const txs = await readTxs(slug, cfg, me, hashes, tsOf, known, (done) => {
    if (hashes.length > 200) onNote?.(`receipts ${done}/${hashes.length}`);
  });

  // Txs that moved no tokens (approvals, check-ins, failed calls) never show up in asset transfers.
  // On Base, Coinbase's free SQL API lists every tx by sender: read just the ones we haven't seen.
  if (cfg.key === 'base' && cdpEnabled() && txs.length < signedCount) {
    try {
      onNote?.('finding silent txs (Coinbase SQL)');
      const seen = new Set(txs.map((t) => t.hash.toLowerCase()));
      const missing = (await baseSentTxs(me, start, end)).filter((r) => !seen.has(r.hash));
      if (missing.length) {
        const ts = new Map(missing.map((r) => [r.hash, r.ts]));
        txs.push(...(await readTxs(slug, cfg, me, missing.map((r) => r.hash), ts, known, (done) => onNote?.(`silent txs ${done}/${missing.length}`))));
      }
    } catch (e) {
      onNote?.(`silent txs skipped: ${String((e as Error).message).slice(0, 120)}`);
    }
  }
  // Elsewhere the nonce tells us how many are missing and between which blocks; finding them needs trace_filter,
  // which Alchemy caps at 100 blocks, so it is off by default (too costly per wallet).
  if (process.env.DEEP_SCAN === '1' && txs.length < signedCount) {
    try {
      const found = await fillNonceGaps(slug, me, startBlock, endBlock, n0, n1, known, (n) => onNote?.(`finding ${signedCount - txs.length - n} silent txs`));
      if (found.length) {
        const blockTs = await blockTimes(slug, [...new Set(found.map((f) => f.block))]);
        const ts = new Map(found.map((f) => [f.hash, blockTs.get(f.block) ?? start]));
        txs.push(...(await readTxs(slug, cfg, me, found.map((f) => f.hash), ts, known)));
      }
    } catch (e) {
      onNote?.(`silent txs skipped: ${String((e as Error).message).slice(0, 160)}`);
    }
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
  // The nonce counts 7702 authorizations too; they aren't transactions, so take them back out.
  const authNonces = [...known.values()].filter((b) => b === -1).length;
  const sent = Math.max(txs.length, signedCount - authNonces);
  return { chain: cfg.key, signedCount: sent, txs, moves, source: 'Alchemy', partial: txs.length < sent };
}
