import fs from 'node:fs';
import path from 'node:path';
import { createPublicClient, getAddress, http, isAddress } from 'viem';
import { mainnet } from 'viem/chains';
import { normalize } from 'viem/ens';
import { CHAINS, PERIOD_END, PERIOD_START } from './chains.ts';
import { fetchExplorerChain } from './sources/explorer.ts';
import { fetchAlchemyChain } from './sources/alchemy.ts';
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

  const pricesP = loadPrices(PERIOD_START);
  const failed: ChainKey[] = [];
  const results = await Promise.all(
    CHAINS.map(async (cfg): Promise<ChainData | null> => {
      onProgress({ type: 'chain', chain: cfg.key, status: 'reading' });
      try {
        const d =
          cfg.source.kind === 'alchemy'
            ? await fetchAlchemyChain(cfg, address, PERIOD_START, PERIOD_END, (note) => onProgress({ type: 'chain', chain: cfg.key, status: 'reading', note }))
            : await fetchExplorerChain(cfg, address, PERIOD_START, PERIOD_END);
        onProgress({ type: 'chain', chain: cfg.key, status: 'done', count: d.signedCount });
        return d;
      } catch (e) {
        failed.push(cfg.key);
        onProgress({ type: 'chain', chain: cfg.key, status: 'failed', note: String((e as Error).message).slice(0, 140) });
        return null;
      }
    })
  );
  const prices = await pricesP;
  const data = await compute(address, name, results.filter(Boolean) as ChainData[], failed, prices, { from: PERIOD_START, to: PERIOD_END }, (label) =>
    onProgress({ type: 'step', label })
  );
  if (!failed.length) writeCache(data);
  return data;
}
