import { fetchJson, throttled } from '../http.ts';
import type { ChainConfig } from '../chains.ts';
import type { ChainData, Tx, TokenMove } from '../types.ts';

const ZERO = '0x0000000000000000000000000000000000000000';
const hex = (n: number) => '0x' + n.toString(16);

function rpcUrl(cfg: ChainConfig): string {
  if (cfg.source.kind !== 'alchemy') throw new Error(`${cfg.key} is not Alchemy-backed`);
  // A full per-network URL wins (an Alchemy app may only have some networks enabled).
  const direct = cfg.key === 'base' ? process.env.ALCHEMY_BASE_RPC : undefined;
  if (direct) return direct.replace(/^"|"$/g, '');
  const key = process.env.ALCHEMY_API_KEY;
  if (!key) throw new Error('ALCHEMY_API_KEY is not set');
  return `https://${cfg.source.network}.g.alchemy.com/v2/${key}`;
}

async function rpc(cfg: ChainConfig, body: unknown): Promise<any> {
  return throttled('alchemy', 80, () =>
    fetchJson(rpcUrl(cfg), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, { retries: 4 })
  );
}

async function one(cfg: ChainConfig, method: string, params: unknown[]): Promise<any> {
  const r = await rpc(cfg, { jsonrpc: '2.0', id: 1, method, params });
  if (r.error) throw new Error(`${method}: ${r.error.message}`);
  return r.result;
}

/** Base produces a block every 2s; estimate then correct against real block timestamps. */
async function blockAt(cfg: ChainConfig, ts: number): Promise<number> {
  const head = parseInt(await one(cfg, 'eth_blockNumber', []), 16);
  const headBlock = await one(cfg, 'eth_getBlockByNumber', [hex(head), false]);
  let guess = head - Math.round((parseInt(headBlock.timestamp, 16) - ts) / 2);
  for (let i = 0; i < 3; i++) {
    const b = await one(cfg, 'eth_getBlockByNumber', [hex(Math.max(0, Math.min(head, guess))), false]);
    const diff = ts - parseInt(b.timestamp, 16);
    if (diff === 0 || Math.abs(diff) < 2) break;
    guess += Math.ceil(diff / 2);
  }
  return Math.max(0, Math.min(head, guess));
}

async function transfers(cfg: ChainConfig, filter: Record<string, unknown>): Promise<any[]> {
  const out: any[] = [];
  let pageKey: string | undefined;
  for (let guard = 0; guard < 200; guard++) {
    const res = await one(cfg, 'alchemy_getAssetTransfers', [{ ...filter, withMetadata: true, maxCount: '0x3e8', order: 'asc', ...(pageKey ? { pageKey } : {}) }]);
    out.push(...res.transfers);
    pageKey = res.pageKey;
    if (!pageKey) break;
  }
  return out;
}

export async function fetchAlchemyChain(cfg: ChainConfig, address: string, start: number, end: number, onNote?: (n: string) => void): Promise<ChainData> {
  const me = address.toLowerCase();
  const now = Math.floor(Date.now() / 1000);
  const startBlock = await blockAt(cfg, start);
  const endTag = end > now ? 'latest' : hex(await blockAt(cfg, end));

  // Exact number of txs signed in the period, straight from the account nonce.
  const [n0, n1] = await Promise.all([
    one(cfg, 'eth_getTransactionCount', [me, hex(startBlock)]),
    one(cfg, 'eth_getTransactionCount', [me, endTag])
  ]);
  const signedCount = parseInt(n1, 16) - parseInt(n0, 16);

  const range = { fromBlock: hex(startBlock), toBlock: endTag };
  const [outT, inT] = await Promise.all([
    transfers(cfg, { ...range, fromAddress: me, category: ['external', 'erc20', 'erc721', 'erc1155'] }),
    transfers(cfg, { ...range, toAddress: me, category: ['external', 'internal', 'erc20', 'erc721', 'erc1155'] })
  ]);
  const all = [...outT, ...inT];
  const tsOf = new Map<string, number>();
  for (const t of all) tsOf.set(t.hash, Math.floor(Date.parse(t.metadata.blockTimestamp) / 1000));
  const hashes = [...tsOf.keys()];
  onNote?.(`reading ${hashes.length} tx receipts`);

  // Batch-fetch each tx and receipt; keep only txs the wallet itself signed.
  const txs: Tx[] = [];
  for (let i = 0; i < hashes.length; i += 40) {
    const chunk = hashes.slice(i, i + 40);
    const batch = chunk.flatMap((h, j) => [
      { jsonrpc: '2.0', id: j * 2, method: 'eth_getTransactionByHash', params: [h] },
      { jsonrpc: '2.0', id: j * 2 + 1, method: 'eth_getTransactionReceipt', params: [h] }
    ]);
    const res: any[] = await rpc(cfg, batch);
    const byId = new Map(res.map((r) => [r.id, r.result]));
    chunk.forEach((h, j) => {
      const tx = byId.get(j * 2);
      const rc = byId.get(j * 2 + 1);
      if (!tx || !rc || String(tx.from).toLowerCase() !== me) return;
      const fee = BigInt(rc.gasUsed) * BigInt(rc.effectiveGasPrice ?? tx.gasPrice ?? 0) + BigInt(rc.l1Fee ?? 0);
      const input: string = tx.input ?? '0x';
      txs.push({
        chain: cfg.key,
        hash: h,
        ts: tsOf.get(h)!,
        to: tx.to ? String(tx.to).toLowerCase() : null,
        valueWei: BigInt(tx.value).toString(),
        feeWei: fee.toString(),
        selector: input.length >= 10 ? input.slice(0, 10).toLowerCase() : null,
        method: null,
        ok: rc.status === '0x1',
        created: rc.contractAddress ? String(rc.contractAddress).toLowerCase() : null
      });
    });
    if (i % 200 === 0 && i > 0) onNote?.(`receipts ${Math.min(i + 40, hashes.length)}/${hashes.length}`);
  }

  const moves: TokenMove[] = [];
  for (const t of all) {
    const ts = tsOf.get(t.hash)!;
    if (ts < start || ts >= end) continue;
    const from = String(t.from).toLowerCase();
    const to = String(t.to ?? '').toLowerCase();
    const dir: TokenMove['dir'] = to === me ? 'in' : 'out';
    if (t.category === 'external' || t.category === 'internal') {
      moves.push({ chain: cfg.key, hash: t.hash, ts, token: 'native', symbol: 'ETH', kind: 'erc20', amount: Number(t.value ?? 0), dir, counterparty: dir === 'in' ? from : to, mint: false });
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
