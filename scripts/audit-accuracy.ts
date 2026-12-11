// Audit: (1) is the receipt's first tx really the earliest 2026 tx on every chain? (2) is Optimism gas complete?
import { kvGet } from '../src/lib/kv.ts';
import { rpcUrlFor } from '../src/lib/rpc.ts';

const ME = '0x1d6038a425059545996eb14e34cfb8a3b7791ec5';
const K = process.env.ALCHEMY_API_KEY!.trim();
const B = process.env.BLOCKSCOUT_API_KEY!.trim();
const d: any = await kvGet(`receipt:v2:${ME}`);
if (!d) throw new Error('no cached receipt; run the probe first');

const call = async (url: string, body: unknown) => (await (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json());
const one = async (url: string, method: string, params: unknown[]) => (await call(url, { jsonrpc: '2.0', id: 1, method, params })).result;
async function blockAt(url: string, ts: number) {
  let lo = 0;
  let hi = parseInt(await one(url, 'eth_blockNumber', []), 16);
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const b = await one(url, 'eth_getBlockByNumber', ['0x' + mid.toString(16), false]);
    if (!b || parseInt(b.timestamp, 16) < ts) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
const hex = (n: number) => '0x' + n.toString(16);

// 1) First tx: count txs each chain's nonce shows between 2026-01-01 00:00 UTC and the receipt's first tx.
const first = d.firstTx.ts;
console.log('receipt first tx:', new Date(first * 1000).toISOString(), d.firstTx.chain);
const earlier: string[] = [];
for (const c of d.coverage) {
  const url = rpcUrlFor(c.chain);
  if (!url || c.chain === 'sei' || c.chain === 'arc') continue; // no reliable historical state on these RPCs
  try {
    const a = await blockAt(url, 1767225600);
    const b = await blockAt(url, first);
    const n0 = parseInt(await one(url, 'eth_getTransactionCount', [ME, hex(a - 1)]), 16);
    const n1 = parseInt(await one(url, 'eth_getTransactionCount', [ME, hex(b - 1)]), 16);
    if (n1 - n0 > 0) earlier.push(`${c.chain}: ${n1 - n0}`);
  } catch (e) {
    earlier.push(`${c.chain}: check failed`);
  }
}
console.log('chains with a tx before it:', earlier.join(', ') || 'none');

// 2) Optimism gas: real fees from receipts, split into L2 execution and L1 data fee.
const list = await (await fetch(`https://api.blockscout.com/v2/api?chain_id=10&module=account&action=txlist&address=${ME}&startblock=145813412&sort=asc&page=1&offset=1000&apikey=${B}`)).json();
const hashes: string[] = list.result.filter((t: any) => t.from.toLowerCase() === ME).map((t: any) => t.hash);
let l2 = 0n;
let l1 = 0n;
for (let i = 0; i < hashes.length; i += 50) {
  const batch = hashes.slice(i, i + 50).map((h, j) => ({ jsonrpc: '2.0', id: j, method: 'eth_getTransactionReceipt', params: [h] }));
  const res = await call(`https://opt-mainnet.g.alchemy.com/v2/${K}`, batch);
  for (const r of res) {
    if (!r.result) continue;
    l2 += BigInt(r.result.gasUsed) * BigInt(r.result.effectiveGasPrice);
    l1 += BigInt(r.result.l1Fee ?? 0);
  }
}
const opGas = d.gas.byChain.find((g: any) => g.chain === 'optimism');
console.log(`Optimism ${hashes.length} txs: L2 execution ${(Number(l2) / 1e18).toFixed(7)} ETH, L1 data fee ${(Number(l1) / 1e18).toFixed(7)} ETH; receipt shows $${opGas?.usd.toFixed(4)}`);
export {};
