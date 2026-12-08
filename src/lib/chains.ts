import type { ChainKey } from './types.ts';

export interface ChainConfig {
  key: ChainKey;
  id: number;
  label: string;
  native: 'ETH' | 'POL';
  explorer: string; // tx page prefix
  source:
    | { kind: 'etherscan' }
    | { kind: 'blockscout'; base: string }
    | { kind: 'alchemy'; network: string };
}

/**
 * Data source per chain, picked from live probes (2026-12-08):
 * - Etherscan V2 free tier covers Ethereum, Arbitrum and Polygon, but not Base or Optimism.
 * - Optimism's own explorer (Blockscout) serves the Etherscan-compatible API without a key.
 * - base.blockscout.com sits behind a Cloudflare challenge, so Base uses Alchemy
 *   (exact count from the nonce, details from asset transfers).
 */
export const CHAINS: ChainConfig[] = [
  { key: 'ethereum', id: 1, label: 'Ethereum', native: 'ETH', explorer: 'https://etherscan.io/tx/', source: { kind: 'etherscan' } },
  { key: 'base', id: 8453, label: 'Base', native: 'ETH', explorer: 'https://basescan.org/tx/', source: { kind: 'alchemy', network: 'base-mainnet' } },
  { key: 'arbitrum', id: 42161, label: 'Arbitrum', native: 'ETH', explorer: 'https://arbiscan.io/tx/', source: { kind: 'etherscan' } },
  { key: 'optimism', id: 10, label: 'Optimism', native: 'ETH', explorer: 'https://optimistic.etherscan.io/tx/', source: { kind: 'blockscout', base: 'https://explorer.optimism.io' } },
  { key: 'polygon', id: 137, label: 'Polygon', native: 'POL', explorer: 'https://polygonscan.com/tx/', source: { kind: 'etherscan' } }
];

export const chainByKey = (k: ChainKey) => CHAINS.find((c) => c.key === k)!;

export const YEAR = 2026;
export const PERIOD_START = Date.UTC(YEAR, 0, 1) / 1000;
export const PERIOD_END = Date.UTC(YEAR + 1, 0, 1) / 1000;
