// Runs the full data pipeline for one wallet and prints the receipt JSON.
// Usage: node --env-file=.env.local scripts/probe.ts olumi.eth [--fresh]
import { buildReceipt } from '../src/lib/build.ts';

const input = process.argv[2] ?? 'olumi.eth';
const t0 = Date.now();
const data = await buildReceipt(
  input,
  (p) => {
    const s = (Date.now() - t0) / 1000;
    if (p.type === 'resolve') console.error(`[${s.toFixed(1)}s] ${p.input} -> ${p.address}`);
    else if (p.type === 'chain') console.error(`[${s.toFixed(1)}s] ${p.chain}: ${p.status}${p.count != null ? ` (${p.count} txs)` : ''}${p.note ? ` ${p.note}` : ''}`);
    else console.error(`[${s.toFixed(1)}s] ${p.label}`);
  },
  { fresh: process.argv.includes('--fresh') }
);
console.error(`[${((Date.now() - t0) / 1000).toFixed(1)}s] done`);
console.log(JSON.stringify(data, null, 2));
