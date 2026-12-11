import { decodeFunctionResult, encodeFunctionData, parseAbi } from 'viem';
import { ethCall } from './rpc.ts';
import { kvOnce } from './kv.ts';
import { chainLabel } from './chains.ts';
import type { ChainKey } from './types.ts';
import type { Label } from './labels.ts';

/**
 * Names that only the chain itself knows:
 * - Veda vaults (BoringVault / Teller / AtomicQueue): the vault's share token names the consumer app (e.g. "Nest Treasuries Vault").
 * - Aave V3 forks (PoolV3 / L2Pool / Pool): the pool's addresses provider stores a market id ("Sei Yei Market", "Aave Ethereum Market").
 */
const abi = parseAbi([
  'function symbol() view returns (string)',
  'function name() view returns (string)',
  'function vault() view returns (address)',
  'function ADDRESSES_PROVIDER() view returns (address)',
  'function getMarketId() view returns (string)'
]);
type Fn = 'symbol' | 'name' | 'vault' | 'ADDRESSES_PROVIDER' | 'getMarketId';
async function read(chain: ChainKey, to: string, fn: Fn): Promise<string | null> {
  const hex = await ethCall(chain, to, encodeFunctionData({ abi, functionName: fn }));
  if (!hex) return null;
  try {
    return String(decodeFunctionResult({ abi, functionName: fn, data: hex as `0x${string}` }));
  } catch {
    return null;
  }
}

/** Marker labels for Veda contracts that don't say which vault they serve; compute folds them into the user's vault app. */
export const VEDA_UNRESOLVED = 'Veda vault';

export function vedaProduct(name: string, symbol: string): string {
  if (/^nest\b/i.test(name) || /^plume usd$/i.test(name) || symbol === 'pUSD') return 'Nest';
  if (/liquid/i.test(name) || /ether\.?fi/i.test(name)) return 'ether.fi Liquid';
  if (/lombard|lbtcv/i.test(name + symbol)) return 'Lombard';
  if (/turtle/i.test(name)) return 'Turtle';
  if (/hyperbeat/i.test(name)) return 'Hyperbeat';
  return name || symbol || VEDA_UNRESOLVED;
}

const ALIASES: Record<string, string> = { Yei: 'Yei Finance' };

export async function onchainLabel(chain: ChainKey, addr: string, raw: string): Promise<Label | null> {
  if (/boringvault|teller|atomicqueue|accountantwithrate/i.test(raw)) {
    return kvOnce(`veda:${chain}:${addr}`, async (): Promise<Label> => {
      let vault: string | null = addr;
      if (/teller/i.test(raw)) vault = await read(chain, addr, 'vault');
      if (/atomicqueue/i.test(raw) || !vault) return { name: VEDA_UNRESOLVED, kind: 'Lending', source: `veda: ${raw}` };
      const [name, symbol] = await Promise.all([read(chain, vault, 'name'), read(chain, vault, 'symbol')]);
      return { name: vedaProduct(name ?? '', symbol ?? ''), kind: 'Lending', source: `veda: ${name ?? '?'} (${symbol ?? '?'})` };
    });
  }
  if (/poolv3|l2pool|poolinstance|(^|\s)pool(\s|$)/i.test(raw)) {
    return kvOnce(`aavefork:${chain}:${addr}`, async (): Promise<Label | null> => {
      const provider = await read(chain, addr, 'ADDRESSES_PROVIDER');
      const market = provider ? await read(chain, provider, 'getMarketId') : null;
      if (!market) return null;
      if (/aave/i.test(market)) return { name: 'Aave', kind: 'Lending', source: `market: ${market}` };
      const words = market.replace(/\bmarket\b/i, '').split(/\s+/).filter((w) => w && w.toLowerCase() !== chainLabel(chain).toLowerCase() && !/^v\d$/i.test(w));
      const base = words.join(' ').trim();
      return base ? { name: ALIASES[base] ?? base, kind: 'Lending', source: `market: ${market}` } : null;
    });
  }
  return null;
}
