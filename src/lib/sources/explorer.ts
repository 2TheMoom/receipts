import { fetchJson, throttled } from '../http.ts';
import type { ChainConfig } from '../chains.ts';
import type { ChainData, Tx, TokenMove } from '../types.ts';
import type { RawLog } from '../events.ts';
import { acquireSlot, kvGet, kvOnce, kvSet } from '../kv.ts';

const ZERO = '0x0000000000000000000000000000000000000000';

function endpoint(cfg: ChainConfig, params: Record<string, string | number>): { url: string; key: string; gap: number } {
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  if (cfg.source.kind === 'etherscan') {
    const key = process.env.ETHERSCAN_API_KEY;
    if (!key) throw new Error('ETHERSCAN_API_KEY is not set');
    qs.set('chainid', String(cfg.id));
    qs.set('apikey', key);
    // Free tier: 3 calls/sec per key now (its own error says so), shared across chains.
    return { url: `https://api.etherscan.io/v2/api?${qs}`, key: 'etherscan', gap: 340 };
  }
  if (cfg.source.kind === 'blockscout') {
    // With a free Blockscout key (dev.blockscout.com): the multichain API, 5 req/s and 100k credits/day.
    // Free tier covers every chain except Base. Without a key: the chain's own explorer, which rate-limits hard.
    const proKey = process.env.BLOCKSCOUT_API_KEY?.trim();
    if (proKey) {
      qs.set('chain_id', String(cfg.id));
      qs.set('apikey', proKey);
      return { url: `https://api.blockscout.com/v2/api?${qs}`, key: 'blockscout-pro', gap: 220 };
    }
    return { url: `${cfg.source.base}/api?${qs}`, key: `blockscout:${cfg.key}`, gap: 600 };
  }
  throw new Error(`${cfg.key} is not an explorer-backed chain`);
}

async function call(cfg: ChainConfig, params: Record<string, string | number>): Promise<any> {
  const { url, key, gap } = endpoint(cfg, params);
  // Optimism has an Alchemy fallback, so fail fast there; Plume has none, so be patient.
  const retries = cfg.source.kind === 'blockscout' ? (cfg.source.fallback ? 1 : 4) : 5;
  return throttled(key, gap, async () => {
    // Shared across all instances: Etherscan and Blockscout free tiers both allow 5 calls/s per key in total.
    if (key === 'etherscan') await acquireSlot('etherscan', 3);
    if (key === 'blockscout-pro') await acquireSlot('blockscout-pro', 4);
    return fetchJson(url, {}, {
      retries,
      timeoutMs: 55000, // huge spam-token lists (e.g. vitalik.eth) can take 30s+ on explorers
      retryOn: (b) => b && b.status === '0' && typeof b.result === 'string' && /rate limit|try again|timeout/i.test(b.result)
    });
  });
}

export async function blockAt(cfg: ChainConfig, ts: number): Promise<number> {
  const b = await call(cfg, { module: 'block', action: 'getblocknobytime', timestamp: ts, closest: 'after' });
  const n = Number(typeof b.result === 'object' ? b.result?.blockNumber : b.result);
  if (!Number.isFinite(n)) throw new Error(`${cfg.label}: no block for ${ts}: ${JSON.stringify(b).slice(0, 160)}`);
  return n;
}

const PAGE = 1000; // Etherscan's free tier now returns at most 1,000 rows per call (Blockscout accepts the same)
/** Cost cap for whale wallets, in pages per list. */
const MAX_PAGES: Record<string, number> = { txlist: 30, tokentx: 15, tokennfttx: 5, token1155tx: 5, txlistinternal: 10 };

/**
 * Pages through an Etherscan-style account list by moving startblock forward, until a page comes back short.
 * Stops at the list's page cap or at stopAt (the scan's soft deadline); `cut` reports rows left unread.
 */
async function listAll(cfg: ChainConfig, action: string, address: string, startblock: number, cut?: { truncated: boolean }, stopAt = Infinity): Promise<any[]> {
  const rows: any[] = [];
  const seen = new Set<string>();
  let from = startblock;
  // Time cap per list too: spam-heavy token lists can take 30s per page (vitalik.eth's on Optimism).
  const listEnd = Date.now() + (action === 'txlist' ? 90_000 : 45_000);
  for (let guard = 0; ; guard++) {
    if (guard === (MAX_PAGES[action] ?? 5) || (guard > 0 && (Date.now() > stopAt || Date.now() > listEnd))) {
      if (cut) cut.truncated = true;
      break;
    }
    const r = await call(cfg, { module: 'account', action, address, startblock: from, endblock: 999999999, sort: 'asc', page: 1, offset: PAGE });
    if (!Array.isArray(r.result)) {
      if (r.status === '0' && /no (transactions|token transfers|records)/i.test(String(r.message) + String(r.result))) break;
      if (action !== 'txlist') return rows; // optional lists: tolerate unsupported actions
      throw new Error(`${cfg.label} ${action}: ${JSON.stringify(r).slice(0, 200)}`);
    }
    let added = 0;
    for (const row of r.result) {
      const id = `${row.hash}:${row.logIndex ?? ''}:${row.tokenID ?? ''}:${row.contractAddress ?? ''}`;
      if (!seen.has(id)) {
        seen.add(id);
        rows.push(row);
        added++;
      }
    }
    // Etherscan sometimes returns 999 rows on a page that isn't the last (seen on a 5,574-tx wallet): only a clearly
    // short page means the end.
    if (r.result.length < PAGE * 0.9) break;
    // Next page starts at the last block (its other rows are deduped); a block holding a whole page is skipped past.
    const last = Number(r.result[r.result.length - 1].blockNumber);
    if (!added && cut) cut.truncated = true;
    from = added ? last : last + 1;
  }
  return rows;
}

export async function fetchExplorerChain(cfg: ChainConfig, address: string, start: number, end: number, stopAt = Infinity): Promise<ChainData> {
  const me = address.toLowerCase();
  const startBlock = await kvOnce(`startblock:${cfg.key}:${start}`, () => blockAt(cfg, start));
  const inPeriod = (ts: number) => ts >= start && ts < end;

  const cut = { truncated: false };
  const raw = await listAll(cfg, 'txlist', me, startBlock, cut, stopAt);
  const txs: Tx[] = raw
    .filter((t) => String(t.from).toLowerCase() === me && inPeriod(Number(t.timeStamp)))
    .map((t) => {
      const input: string = t.input ?? '0x';
      const fee = BigInt(t.gasUsed || 0) * BigInt(t.gasPrice || 0);
      return {
        chain: cfg.key,
        hash: t.hash,
        ts: Number(t.timeStamp),
        to: t.to ? String(t.to).toLowerCase() : null,
        valueWei: String(t.value ?? '0'),
        feeWei: fee.toString(),
        selector: input && input.length >= 10 ? input.slice(0, 10).toLowerCase() : null,
        method: t.functionName ? String(t.functionName).split('(')[0] || null : null,
        ok: String(t.isError) !== '1',
        created: !t.to && t.contractAddress ? String(t.contractAddress).toLowerCase() : null,
        block: Number(t.blockNumber) || undefined
      };
    });

  // A self-call that is a 7702 upgrade also spends the next nonce on its authorization. Explorer lists don't show
  // authorization lists, so count a missing nonce right after a self-call as one (the nonce check in build uses it).
  const sentNonces = new Set(raw.filter((t) => String(t.from).toLowerCase() === me).map((t) => Number(t.nonce)));
  const maxNonce = Math.max(-1, ...sentNonces);
  let authNonces = 0;
  for (const t of raw) {
    const n = Number(t.nonce);
    if (String(t.from).toLowerCase() === me && String(t.to).toLowerCase() === me && n + 1 < maxNonce && !sentNonces.has(n + 1)) authNonces++;
  }

  const moves: TokenMove[] = [];
  const pushMoves = (rows: any[], kind: TokenMove['kind']) => {
    for (const r of rows) {
      const ts = Number(r.timeStamp);
      if (!inPeriod(ts)) continue;
      const from = String(r.from).toLowerCase();
      const to = String(r.to).toLowerCase();
      if (from !== me && to !== me) continue;
      let amount = 1;
      if (kind === 'erc20') {
        const dec = Number(r.tokenDecimal || 18);
        amount = Number(r.value) / 10 ** dec;
      } else if (kind === 'erc1155') {
        amount = Number(r.tokenValue || 1);
      }
      moves.push({
        chain: cfg.key,
        hash: r.hash,
        ts,
        token: String(r.contractAddress).toLowerCase(),
        symbol: String(r.tokenSymbol || r.tokenName || '?'),
        kind,
        amount,
        dir: to === me ? 'in' : 'out',
        counterparty: to === me ? from : to,
        mint: from === ZERO
      });
    }
  };
  pushMoves(await listAll(cfg, 'tokentx', me, startBlock, undefined, stopAt), 'erc20');
  pushMoves(await listAll(cfg, 'tokennfttx', me, startBlock, undefined, stopAt), 'erc721');
  pushMoves(await listAll(cfg, 'token1155tx', me, startBlock, undefined, stopAt), 'erc1155');

  // Native coin received inside contract calls (e.g. a swap that pays out ETH).
  for (const r of await listAll(cfg, 'txlistinternal', me, startBlock, undefined, stopAt)) {
    const ts = Number(r.timeStamp);
    if (!inPeriod(ts) || String(r.to).toLowerCase() !== me || String(r.isError) === '1') continue;
    moves.push({ chain: cfg.key, hash: r.hash, ts, token: 'native', symbol: cfg.native, kind: 'erc20', amount: Number(r.value) / 1e18, dir: 'in', counterparty: String(r.from).toLowerCase(), mint: false });
  }

  return {
    chain: cfg.key,
    signedCount: txs.length,
    txs,
    moves,
    source: cfg.source.kind === 'etherscan' ? 'Etherscan' : 'Blockscout',
    partial: cut.truncated,
    authNonces
  };
}

/**
 * Event logs straight from the explorer's index, for txs whose receipts pruned RPC nodes no longer serve
 * (e.g. Sei). Looks up each LI.FI topic in the tx's own block and keeps the logs from that tx.
 */
export async function explorerLogsForTx(cfg: ChainConfig, block: number, hash: string, topics: string[]): Promise<RawLog[]> {
  const out: RawLog[] = [];
  for (const topic0 of topics) {
    const r = await call(cfg, { module: 'logs', action: 'getLogs', fromBlock: block, toBlock: block, topic0 }).catch(() => null);
    for (const l of Array.isArray(r?.result) ? r.result : []) {
      if (String(l.transactionHash).toLowerCase() === hash.toLowerCase()) out.push({ address: String(l.address).toLowerCase(), topics: l.topics, data: l.data });
    }
  }
  return out;
}

/**
 * Who deployed each contract (lowercase address -> creator), from the explorer's contract-creation index,
 * up to 5 addresses per call. Cached for good: a contract's deployer never changes ('' = unknown).
 */
export async function contractCreators(cfg: ChainConfig, addrs: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const todo: string[] = [];
  for (const a of addrs) {
    const hit = await kvGet<{ c: string }>(`creator:${cfg.key}:${a}`);
    if (hit) out.set(a, hit.c);
    else todo.push(a);
  }
  if (cfg.source.kind !== 'etherscan' && cfg.source.kind !== 'blockscout') return out;
  for (let i = 0; i < todo.length; i += 5) {
    const chunk = todo.slice(i, i + 5);
    const r = await call(cfg, { module: 'contract', action: 'getcontractcreation', contractaddresses: chunk.join(',') }).catch(() => null);
    if (!Array.isArray(r?.result)) continue; // unsupported or busy: leave uncached, try again next scan
    const found = new Map<string, string>(r.result.map((x: any) => [String(x.contractAddress).toLowerCase(), String(x.contractCreator ?? '').toLowerCase()]));
    for (const a of chunk) {
      const c = found.get(a) ?? '';
      out.set(a, c);
      await kvSet(`creator:${cfg.key}:${a}`, { c }, 60 * 60 * 24 * 365);
    }
  }
  return out;
}
