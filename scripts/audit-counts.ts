// Audit: per-chain tx counts on the receipt vs. the wallet nonce read straight from each chain's RPC.
import { chainByKey, PERIOD_START } from '../src/lib/chains.ts';
import { rpcUrlFor } from '../src/lib/rpc.ts';
import { kvGet } from '../src/lib/kv.ts';
const ME = '0x1d6038a425059545996eb14e34cfb8a3b7791ec5';
const d: any = await kvGet(`receipt:v2:${ME}`);
if (!d) throw new Error('no cached receipt; run the probe first');
const call = async (url: string, method: string, params: unknown[]) => (await (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()).result;
async function blockAt(url: string, ts: number) {
  let lo = 0, hi = parseInt(await call(url, 'eth_blockNumber', []), 16);
  while (lo < hi) { const mid = (lo + hi) >> 1; const b = await call(url, 'eth_getBlockByNumber', ['0x' + mid.toString(16), false]); if (!b || parseInt(b.timestamp, 16) < ts) lo = mid + 1; else hi = mid; }
  return lo;
}
let ok = 0, off = 0;
for (const c of d.coverage) {
  const url = rpcUrlFor(c.chain);
  if (!url || c.chain === 'solana') { console.log(`${c.chain.padEnd(11)} receipt ${c.signed}  (no RPC to check)`); continue; }
  try {
    const sb = await blockAt(url, PERIOD_START);
    const n0 = parseInt(await call(url, 'eth_getTransactionCount', [ME, '0x' + (sb - 1).toString(16)]), 16);
    const n1 = parseInt(await call(url, 'eth_getTransactionCount', [ME, 'latest']), 16);
    const nonce = n1 - n0;
    const diff = c.signed - nonce;
    diff === 0 ? ok++ : off++;
    console.log(`${chainByKey(c.chain).label.padEnd(11)} receipt ${String(c.signed).padStart(5)}  nonce ${String(nonce).padStart(5)}  ${diff === 0 ? 'OK' : `DIFF ${diff > 0 ? '+' : ''}${diff}`}  (itemized ${c.detailed}, via ${c.source})`);
  } catch (e) { console.log(`${c.chain} check failed: ${(e as Error).message.slice(0, 80)}`); }
}
console.log(`\n${ok} chains match exactly, ${off} differ`);
export {};
