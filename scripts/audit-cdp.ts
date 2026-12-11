// Audit: Coinbase SQL API auth + one small Base query (txs sent by the wallet on 1 Jan 2026).
import { baseSentTxs } from '../src/lib/sources/cdp.ts';

const t0 = Date.now();
try {
  const rows = await baseSentTxs('0x1d6038a425059545996eb14e34cfb8a3b7791ec5', Date.UTC(2026, 0, 1) / 1000, Date.UTC(2026, 0, 2) / 1000);
  console.log(`OK in ${Date.now() - t0}ms: ${rows.length} Base txs on 1 Jan 2026; first: ${rows[0] ? new Date(rows[0].ts * 1000).toISOString() + ' ' + rows[0].hash.slice(0, 12) : '-'}`);
} catch (e) {
  console.log(`FAILED in ${Date.now() - t0}ms: ${(e as Error).message.slice(0, 300)}`);
}
export {};
