import fs from 'node:fs';
import path from 'node:path';
import { createPublicClient, getAddress, http, isAddress } from 'viem';
import { mainnet } from 'viem/chains';
import { normalize } from 'viem/ens';
import { CHAINS, PERIOD_END, PERIOD_START } from './chains.ts';
import { fetchExplorerChain } from './sources/explorer.ts';
import { fetchAlchemyChain } from './sources/alchemy.ts';
import { fetchHyperCore } from './sources/hypercore.ts';
import { mapLimit } from './http.ts';
import { loadPrices } from './prices.ts';
import { compute } from './compute.ts';
import type { ChainData, ChainKey, Progress, ReceiptData } from './types.ts';

const ethClient = () =>
  createPublicClient({
    chain: mainnet,
    transport: http(process.env.ALCHEMY_API_KEY ? `https://eth-mainnet.g.alchemy.com/v2/${process.env.ALCHEMY_API_KEY}` : 'https://ethereum-rpc.publicnode.com')
  });

export async function resolveInput(input: string): Promise<{ address: string; name: string | null }> {
  const q = input.trim();
  const client = ethClient();
  if (isAddress(q)) {
    const address = getAddress(q);
    const name = await client.getEnsName({ address }).catch(() => null);
    return { address, name };
  }
  if (!/^[^\s]+\.[a-z]+$/i.test(q)) throw new Error('Enter an ENS name, a Basename or a 0x address.');
  const address = await client.getEnsAddress({ name: normalize(q) });
  if (!address) throw new Error(`${q} does not resolve to an address.`);
  return { address: getAddress(address), name: q.toLowerCase() };
}

const CACHE_DIR = path.join(process.cwd(), '.cache', 'receipts');
const TTL = 60 * 60; // 1 hour
const memory = new Map<string, ReceiptData>();

function readCache(address: string): ReceiptData | null {
  const hit = memory.get(address.toLowerCase());
  if (hit && Date.now() / 1000 - hit.generatedAt < TTL) return hit;
  try {
    const d: ReceiptData = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, `${address.toLowerCase()}.json`), 'utf8'));
    if (Date.now() / 1000 - d.generatedAt < TTL) return d;
  } catch {}
  return null;
}
function writeCache(d: ReceiptData) {
  memory.set(d.address.toLowerCase(), d);
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(path.join(CACHE_DIR, `${d.address.toLowerCase()}.json`), JSON.stringify(d));
  } catch {}
}

export async function buildReceipt(input: string, onProgress: (p: Progress) => void = () => {}, opts: { fresh?: boolean } = {}): Promise<ReceiptData> {
  const { address, name } = await resolveInput(input);
  onProgress({ type: 'resolve', input, address, name });
  if (!opts.fresh) {
    const cached = readCache(address);
    if (cached) {
      for (const c of cached.coverage) onProgress({ type: 'chain', chain: c.chain, status: c.failed ? 'failed' : 'done', count: c.signed });
      return cached;
    }
  }

  const failed: ChainKey[] = [];
  const ALCHEMY_FALLBACK: Record<string, string> = { ethereum: 'eth-mainnet', arbitrum: 'arb-mainnet', polygon: 'polygon-mainnet' };
  const readChain = async (cfg: (typeof CHAINS)[number]): Promise<ChainData | null> => {
    onProgress({ type: 'chain', chain: cfg.key, status: 'reading' });
    const note = (n: string) => onProgress({ type: 'chain', chain: cfg.key, status: 'reading', note: n });
    try {
      let d: ChainData;
      if (cfg.source.kind === 'alchemy') d = await fetchAlchemyChain(cfg, address, PERIOD_START, PERIOD_END, note);
      else {
        try {
          d = await fetchExplorerChain(cfg, address, PERIOD_START, PERIOD_END);
        } catch (e) {
          // Explorer down or rate-limited: fall back to Alchemy (exact count + transfers).
          const slug = cfg.source.kind === 'blockscout' ? cfg.source.fallback : ALCHEMY_FALLBACK[cfg.key];
          if (!slug) throw e;
          note('explorer busy, using Alchemy');
          d = await fetchAlchemyChain(cfg, address, PERIOD_START, PERIOD_END, note, { slug, transfers: true });
        }
      }
      onProgress({ type: 'chain', chain: cfg.key, status: 'done', count: d.signedCount });
      return d;
    } catch (e) {
      failed.push(cfg.key);
      onProgress({ type: 'chain', chain: cfg.key, status: 'failed', note: String((e as Error).message).slice(0, 140) });
      return null;
    }
  };
  const explorerChains = CHAINS.filter((c) => c.source.kind !== 'alchemy');
  const alchemyChains = CHAINS.filter((c) => c.source.kind === 'alchemy');
  const [ex, al, hyperliquid] = await Promise.all([
    Promise.all(explorerChains.map(readChain)),
    mapLimit(alchemyChains, 8, readChain),
    fetchHyperCore(address, PERIOD_START, PERIOD_END).catch(() => null)
  ]);
  if (hyperliquid) onProgress({ type: 'chain', chain: 'hyperliquid', status: 'done', count: hyperliquid.trades, note: 'trades' });
  const results = [...ex, ...al].filter((d): d is ChainData => !!d && d.signedCount > 0);
  onProgress({ type: 'step', label: 'pricing gas' });
  const prices = await loadPrices(PERIOD_START, results.map((d) => d.chain));
  const data = await compute(address, name, results, failed, prices, hyperliquid, CHAINS.length, { from: PERIOD_START, to: PERIOD_END }, (label) =>
    onProgress({ type: 'step', label })
  );
  if (!failed.length) writeCache(data);
  return data;
}
