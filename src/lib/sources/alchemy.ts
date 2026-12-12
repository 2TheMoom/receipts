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
  progress?: (done: number) => void,
  stopAt = Infinity
): Promise<Tx[]> {
  const out: Tx[] = [];
  const chunks: string[][] = [];
  for (let i = 0; i < hashes.length; i += 50) chunks.push(hashes.slice(i, i + 50));
  let done = 0;
  await mapLimit(chunks, 4, async (chunk) => {
    if (Date.now() > stopAt) return; // soft deadline: keep what we have, the count stays exact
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

/** Which of these hashes this wallet sent: one eth_getTransactionByHash each (no receipt), 100 per batch. */
async function sentBy(slug: string, me: string, hashes: string[], stopAt = Infinity): Promise<string[]> {
  const out: string[] = [];
  const chunks: string[][] = [];
  for (let i = 0; i < hashes.length; i += 100) chunks.push(hashes.slice(i, i + 100));
  await mapLimit(chunks, 4, async (chunk) => {
    if (Date.now() > stopAt) return;
    const res: any[] = await rpc(slug, chunk.map((h, j) => ({ jsonrpc: '2.0', id: j, method: 'eth_getTransactionByHash', params: [h] })));
    for (const r of Array.isArray(res) ? res : []) if (r?.result && String(r.result.from).toLowerCase() === me) out.push(chunk[r.id]);
  });
  return out;
}

/** Cost cap for the nonce search: eth_getTransactionCount lookups per chain (batched, so it stays fast). */
const NONCE_BUDGET = 4000;

/**
 * Finds the wallet's txs that left no asset transfer (approvals, check-ins, failed calls), on chains with no
 * free explorer. The nonce counts every tx the wallet sends, so eth_getTransactionCount at a block says how many
 * were mined by then. Known (nonce, block) pairs bound each run of missing nonces; bisecting each run, one batched
 * round per level, pins every missing tx to its exact block, and that block's tx list gives the hash.
 */
async function fillNonceGaps(
  slug: string,
  me: string,
  startBlock: number,
  endBlock: number,
  n0: number,
  n1: number,
  known: Map<number, number>,
  onProgress: (found: number) => void,
  stopAt = Infinity
): Promise<{ hashes: { hash: string; block: number; ts: number }[]; complete: boolean; sponsoredAuths: number; authBlocks: number[] }> {
  type Node = { lo: number; hi: number; cLo: number; cHi: number };
  // Runs of consecutive missing nonces, each bounded by the blocks of its known neighbours.
  // A node means: the nonces cLo..cHi-1 were mined somewhere in blocks lo..hi.
  let frontier: Node[] = [];
  let n = n0;
  while (n < n1) {
    if (known.has(n)) { n++; continue; }
    const a = n;
    while (n < n1 && !known.has(n)) n++;
    const lo = a > n0 && (known.get(a - 1) ?? -1) >= 0 ? known.get(a - 1)! : startBlock; // -1 marks an authorization nonce
    const hi = n < n1 && (known.get(n) ?? -1) >= 0 ? known.get(n)! : endBlock;
    frontier.push({ lo, hi, cLo: a, cHi: n });
  }
  const blocks = new Map<number, number>(); // block -> how many missing nonces were used in it
  let spent = 0;
  let complete = true;
  while (frontier.length) {
    const split = frontier.filter((x) => x.cHi > x.cLo && x.hi > x.lo);
    for (const x of frontier) if (x.cHi > x.cLo && x.hi === x.lo) blocks.set(x.lo, (blocks.get(x.lo) ?? 0) + x.cHi - x.cLo);
    if (!split.length) break;
    if (spent + split.length > NONCE_BUDGET || Date.now() > stopAt) { complete = false; break; }
    spent += split.length;
    // One level of the bisection for every open run, as batched JSON-RPC (50 calls per request).
    const mids = split.map((x) => Math.floor((x.lo + x.hi) / 2));
    const counts: (number | undefined)[] = new Array(mids.length);
    // Under load Alchemy fails single items of a batch (compute-unit throttling): retry just those, with backoff.
    let todo = mids.map((_, i) => i);
    for (let attempt = 0; todo.length && attempt < 4; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
      for (let i = 0; i < todo.length; i += 50) {
        const chunk = todo.slice(i, i + 50);
        const res: any[] = await rpc(slug, chunk.map((k) => ({ jsonrpc: '2.0', id: k, method: 'eth_getTransactionCount', params: [me, hex(mids[k])] }))).catch(() => []);
        for (const r of Array.isArray(res) ? res : []) if (typeof r?.result === 'string') counts[r.id] = parseInt(r.result, 16);
      }
      todo = todo.filter((k) => counts[k] === undefined);
    }
    if (todo.length) throw new Error(`nonce lookup failed for ${todo.length} blocks`);
    frontier = split.flatMap((x, i) => {
      const mid = mids[i];
      const c = Math.min(x.cHi, Math.max(x.cLo, counts[i]!)); // known neighbours' nonces are clamped away
      return [{ lo: x.lo, hi: mid, cLo: x.cLo, cHi: c }, { lo: mid + 1, hi: x.hi, cLo: c, cHi: x.cHi }];
    });
  }
  // Read each pinned block's txs and keep the ones this wallet sent that we haven't seen yet.
  const seenNonce = new Set(known.keys());
  const out: { hash: string; block: number; ts: number }[] = [];
  // A nonce used in a block where this wallet sent nothing was spent by an EIP-7702 authorization that
  // someone else's tx carried (a sponsored upgrade): not a tx of ours, so it comes off the count.
  let sponsoredAuths = 0;
  const authBlocks: number[] = [];
  await mapLimit([...blocks], 4, async ([b, used]) => {
    const blk = await one(slug, 'eth_getBlockByNumber', [hex(b), true]);
    if (!blk) return;
    let explained = 0;
    for (const t of blk.transactions ?? []) {
      if (String(t.from).toLowerCase() !== me) continue;
      const nonce = parseInt(t.nonce, 16);
      if (seenNonce.has(nonce)) continue;
      explained += 1 + (t.authorizationList ?? []).filter((a: any) => parseInt(a.nonce, 16) === nonce + 1).length;
      out.push({ hash: String(t.hash).toLowerCase(), block: b, ts: parseInt(blk.timestamp, 16) });
    }
    if (used > explained) { sponsoredAuths += used - explained; authBlocks.push(b); }
    onProgress(out.length);
  });
  return { hashes: out, complete, sponsoredAuths, authBlocks };
}

export async function fetchAlchemyChain(
  cfg: ChainConfig,
  address: string,
  start: number,
  end: number,
  onNote?: (n: string) => void,
  override?: { slug: string; transfers: boolean },
  stopAt = Infinity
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
  // Outgoing transfers first: they are almost all the wallet's own txs. Incoming ones are mostly airdrops and spam,
  // so they are only checked if the nonce says txs are still missing, and only their sender is read first.
  const outHashes = new Set(outT.map((t) => t.hash));
  const hashes = [...outHashes].filter((h) => tsOf.has(h)).slice(0, 6000);
  if (hashes.length > 200) onNote?.(`reading ${hashes.length} tx receipts`);

  // Batch-fetch each tx and receipt; keep only txs the wallet itself signed.
  const known = new Map<number, number>(); // nonce -> block
  const txs = await readTxs(slug, cfg, me, hashes, tsOf, known, (done) => {
    if (hashes.length > 200) onNote?.(`receipts ${done}/${hashes.length}`);
  }, stopAt);

  // Txs that moved no tokens (approvals, check-ins, failed calls) never show up in asset transfers.
  // On Base, Coinbase's free SQL API lists every tx by sender: read just the ones we haven't seen.
  if (cfg.key === 'base' && cdpEnabled() && txs.length < signedCount && Date.now() < stopAt) {
    try {
      onNote?.('finding silent txs (Coinbase SQL)');
      const seen = new Set(txs.map((t) => t.hash.toLowerCase()));
      const missing = (await baseSentTxs(me, start, end)).filter((r) => !seen.has(r.hash));
      if (missing.length) {
        const ts = new Map(missing.map((r) => [r.hash, r.ts]));
        txs.push(...(await readTxs(slug, cfg, me, missing.map((r) => r.hash), ts, known, (done) => onNote?.(`silent txs ${done}/${missing.length}`), stopAt)));
      }
    } catch (e) {
      onNote?.(`silent txs skipped: ${String((e as Error).message).slice(0, 120)}`);
    }
  }
  let sponsoredAuths = 0;
  // Elsewhere the nonce says how many are missing and between which blocks: bisect it to find each one.
  if (txs.length < signedCount && Date.now() < stopAt) {
    try {
      onNote?.(`finding ${signedCount - txs.length} silent txs`);
      const { hashes: found, complete, sponsoredAuths: sa, authBlocks } = await fillNonceGaps(slug, me, startBlock, endBlock, n0, n1, known, (k) => onNote?.(`silent txs found ${k}`), stopAt);
      if (!complete) onNote?.('silent tx search stopped at its cost cap');
      if (complete && sa) {
        sponsoredAuths = sa;
        onNote?.(`${sa} nonce(s) used by sponsored 7702 authorizations (block ${authBlocks.join(', ')})`);
      }
      const seen = new Set(txs.map((t) => t.hash.toLowerCase()));
      const fresh = found.filter((f) => !seen.has(f.hash));
      if (fresh.length) {
        const ts = new Map(fresh.map((f) => [f.hash, f.ts]));
        txs.push(...(await readTxs(slug, cfg, me, fresh.map((f) => f.hash), ts, known, undefined, stopAt)));
      }
    } catch (e) {
      onNote?.(`silent txs skipped: ${String((e as Error).message).slice(0, 160)}`);
    }
  }
  // Fallback when the nonce search stopped early: claims and mints the wallet sent show up as incoming transfers.
  // Only the sender is read for those (spam is most of them); receipts only for the wallet's own.
  if (txs.length < signedCount - sponsoredAuths && Date.now() < stopAt) {
    const seen = new Set(txs.map((t) => t.hash.toLowerCase()));
    const incoming = [...tsOf.keys()].filter((h) => !outHashes.has(h) && !seen.has(h.toLowerCase())).slice(0, Math.max(0, 6000 - hashes.length));
    const mine = await sentBy(slug, me, incoming, stopAt).catch(() => []);
    if (mine.length) txs.push(...(await readTxs(slug, cfg, me, mine, tsOf, known, undefined, stopAt)));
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
  const sent = Math.max(txs.length, signedCount - authNonces - sponsoredAuths);
  return { chain: cfg.key, signedCount: sent, txs, moves, source: 'Alchemy', partial: txs.length < sent };
}
