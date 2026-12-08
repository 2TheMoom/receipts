// Probes which Alchemy networks this key serves, whether the wallet was active there in 2026,
// and whether alchemy_getAssetTransfers works there. Usage:
// node --env-file=.env.local scripts/probe-networks.ts 0xADDRESS
const KEY = process.env.ALCHEMY_API_KEY!;
const ADDR = (process.argv[2] ?? '0x1d6038A425059545996eB14E34cFb8A3b7791Ec5').toLowerCase();
const START = Date.UTC(2026, 0, 1) / 1000;
const SLUGS = [
  'eth-mainnet', 'base-mainnet', 'arb-mainnet', 'opt-mainnet', 'polygon-mainnet', 'bnb-mainnet', 'monad-mainnet', 'arc-mainnet',
  'hyperliquid-mainnet', 'avax-mainnet', 'linea-mainnet', 'zksync-mainnet', 'scroll-mainnet', 'blast-mainnet', 'unichain-mainnet',
  'worldchain-mainnet', 'ink-mainnet', 'abstract-mainnet', 'sonic-mainnet', 'berachain-mainnet', 'celo-mainnet', 'gnosis-mainnet',
  'soneium-mainnet', 'mantle-mainnet', 'arbnova-mainnet', 'zora-mainnet', 'apechain-mainnet', 'opbnb-mainnet', 'sei-mainnet',
  'lens-mainnet', 'megaeth-mainnet', 'plasma-mainnet', 'katana-mainnet', 'story-mainnet', 'ronin-mainnet', 'rootstock-mainnet',
  'metis-mainnet', 'lisk-mainnet', 'frax-mainnet', 'shape-mainnet', 'degen-mainnet', 'anime-mainnet', 'polynomial-mainnet'
];

async function rpc(slug: string, method: string, params: unknown[]) {
  const r = await fetch(`https://${slug}.g.alchemy.com/v2/${KEY}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  });
  const t = await r.text();
  try { return JSON.parse(t); } catch { return { error: { message: `HTTP ${r.status} ${t.slice(0, 60)}` } }; }
}
const hex = (n: number) => '0x' + n.toString(16);

async function probe(slug: string) {
  const bn = await rpc(slug, 'eth_blockNumber', []);
  if (bn.error || !bn.result) return { slug, ok: false, why: String(bn.error?.message ?? 'no result').slice(0, 70) };
  const head = parseInt(bn.result, 16);
  const nowNonce = parseInt((await rpc(slug, 'eth_getTransactionCount', [ADDR, 'latest'])).result ?? '0x0', 16);
  let startBlock = 0, startNonce = 0;
  if (nowNonce > 0) {
    let lo = 0, hi = head;
    for (let i = 0; i < 40 && lo < hi; i++) {
      const mid = Math.floor((lo + hi) / 2);
      const b = await rpc(slug, 'eth_getBlockByNumber', [hex(mid), false]);
      const ts = parseInt(b.result?.timestamp ?? '0x0', 16);
      if (ts < START) lo = mid + 1; else hi = mid;
    }
    startBlock = lo;
    startNonce = parseInt((await rpc(slug, 'eth_getTransactionCount', [ADDR, hex(startBlock)])).result ?? '0x0', 16);
  }
  const tr = await rpc(slug, 'alchemy_getAssetTransfers', [{ fromBlock: '0x0', toBlock: 'latest', fromAddress: ADDR, category: ['external', 'erc20'], maxCount: '0x1' }]);
  return { slug, ok: true, signed2026: nowNonce - startNonce, lifetime: nowNonce, transfersApi: tr.error ? `no (${String(tr.error.message).slice(0, 50)})` : 'yes' };
}

const out: any[] = [];
let i = 0;
await Promise.all(Array.from({ length: 5 }, async () => {
  while (i < SLUGS.length) out.push(await probe(SLUGS[i++]).catch((e) => ({ slug: SLUGS[i - 1], ok: false, why: String(e).slice(0, 70) })));
}));
out.sort((a, b) => (b.ok - a.ok) || ((b.signed2026 ?? 0) - (a.signed2026 ?? 0)));
for (const r of out) console.log(r.ok ? `${r.slug.padEnd(22)} 2026:${String(r.signed2026).padStart(5)}  lifetime:${String(r.lifetime).padStart(5)}  transfers:${r.transfersApi}` : `${r.slug.padEnd(22)} -- ${r.why}`);

export {};
