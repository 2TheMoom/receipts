// Cost probe: runs one fresh scan and tallies every external call. Alchemy calls are priced with its published
// CU table (Pay As You Go: $0.50 per 1M CU). Usage: node --env-file=.env.local scripts/cost.ts <address|name>
const CU: Record<string, number> = {
  eth_getTransactionReceipt: 20, eth_getTransactionByHash: 20, eth_getTransactionCount: 20, eth_getBlockByNumber: 20,
  eth_blockNumber: 10, eth_chainId: 0, eth_call: 26, eth_getStorageAt: 20, eth_getCode: 20, alchemy_getAssetTransfers: 120,
  trace_filter: 40, getSignaturesForAddress: 40, getTransaction: 40
};
const alchemy = new Map<string, { calls: number; cu: number }>();
const hosts = new Map<string, number>();
const upstashCmds = new Map<string, number>();
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(typeof input === 'string' ? input : input.url);
  const host = new URL(url).host;
  if (host.endsWith('.g.alchemy.com')) {
    let body: any = null;
    try { body = JSON.parse(init?.body ?? 'null'); } catch {}
    for (const c of Array.isArray(body) ? body : body ? [body] : []) {
      const m = String(c?.method ?? '?');
      const e = alchemy.get(m) ?? { calls: 0, cu: 0 };
      e.calls++;
      e.cu += CU[m] ?? 20;
      alchemy.set(m, e);
    }
  } else if (host.endsWith('.upstash.io')) {
    let cmd: any = null;
    try { cmd = JSON.parse(init?.body ?? 'null'); } catch {}
    const k = `${cmd?.[0]} ${String(cmd?.[1] ?? '').split(':').slice(0, 2).join(':')}`;
    upstashCmds.set(k, (upstashCmds.get(k) ?? 0) + 1);
  } else hosts.set(host, (hosts.get(host) ?? 0) + 1);
  return realFetch(input, init);
}) as typeof fetch;

const { buildReceipt } = await import('../src/lib/build.ts');
const t0 = Date.now();
const cpu0 = process.cpuUsage();
const d = await buildReceipt(process.argv[2], () => {}, { fresh: true });
const total = [...alchemy.values()].reduce((s, e) => s + e.cu, 0);
console.log(`${process.argv[2]}: ${d.coverage.reduce((s: number, c: any) => s + c.signed, 0)} txs, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
console.log(`Alchemy: ${total.toLocaleString('en-US')} CU = $${((total / 1e6) * 0.5).toFixed(4)}`);
for (const [m, e] of [...alchemy.entries()].sort((a, b) => b[1].cu - a[1].cu)) console.log(`  ${m.padEnd(28)} ${String(e.calls).padStart(7)} calls ${e.cu.toLocaleString('en-US').padStart(10)} CU`);
console.log('Other hosts:', [...hosts.entries()].sort((a, b) => b[1] - a[1]).map(([h, n]) => `${h} ${n}`).join(', '));
console.log('Upstash:', [...upstashCmds.values()].reduce((s, n) => s + n, 0), 'commands:', [...upstashCmds.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', '));
const cpu = process.cpuUsage(cpu0);
console.log(`CPU: ${((cpu.user + cpu.system) / 1e6).toFixed(1)}s active, ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB RSS`);
process.exit(0);
export {};
