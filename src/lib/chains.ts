import type { ChainKey } from './types.ts';

export type Source =
  | { kind: 'etherscan' }
  | { kind: 'blockscout'; base: string; fallback?: string } // falls back to Alchemy (slug) when the explorer rate-limits
  | { kind: 'alchemy'; slug: string; transfers: boolean } // transfers=false: exact count only
  | { kind: 'solana' };

export interface ChainConfig {
  key: ChainKey;
  id: number;
  label: string;
  native: string; // gas coin symbol
  priceId: string | null; // DefiLlama coin id for the gas coin
  explorer: string; // tx page prefix
  source: Source;
}

const A = (slug: string, transfers = true): Source => ({ kind: 'alchemy', slug, transfers });
const BLOCKSCAN = 'https://blockscan.com/tx/';

/**
 * Data source per chain, picked from live probes (2026-12-08):
 * - Etherscan V2 free tier covers Ethereum, Arbitrum, Polygon, Sonic, Mantle, Sei and MegaETH with full detail.
 * - Plume has no Alchemy network: its Blockscout explorer serves the Etherscan-style API.
 * - Optimism's Blockscout explorer is keyless but rate-limits hard, so it falls back to Alchemy.
 * - Everything else is Alchemy: exact count from the account nonce, details from asset transfers
 *   where Alchemy supports that API ("count only" chains show just the number).
 */
export const CHAINS: ChainConfig[] = [
  { key: 'ethereum', id: 1, label: 'Ethereum', native: 'ETH', priceId: 'coingecko:ethereum', explorer: 'https://etherscan.io/tx/', source: { kind: 'etherscan' } },
  { key: 'base', id: 8453, label: 'Base', native: 'ETH', priceId: 'coingecko:ethereum', explorer: 'https://basescan.org/tx/', source: A('base-mainnet') },
  { key: 'arbitrum', id: 42161, label: 'Arbitrum', native: 'ETH', priceId: 'coingecko:ethereum', explorer: 'https://arbiscan.io/tx/', source: { kind: 'etherscan' } },
  { key: 'optimism', id: 10, label: 'Optimism', native: 'ETH', priceId: 'coingecko:ethereum', explorer: 'https://optimistic.etherscan.io/tx/', source: { kind: 'blockscout', base: 'https://explorer.optimism.io', fallback: 'opt-mainnet' } },
  { key: 'polygon', id: 137, label: 'Polygon', native: 'POL', priceId: 'coingecko:polygon-ecosystem-token', explorer: 'https://polygonscan.com/tx/', source: { kind: 'etherscan' } },
  { key: 'bnb', id: 56, label: 'BNB Chain', native: 'BNB', priceId: 'coingecko:binancecoin', explorer: 'https://bscscan.com/tx/', source: A('bnb-mainnet') },
  { key: 'avalanche', id: 43114, label: 'Avalanche', native: 'AVAX', priceId: 'coingecko:avalanche-2', explorer: 'https://snowtrace.io/tx/', source: A('avax-mainnet') },
  { key: 'monad', id: 143, label: 'Monad', native: 'MON', priceId: 'coingecko:monad', explorer: 'https://monadscan.com/tx/', source: A('monad-mainnet') },
  { key: 'arc', id: 5042, label: 'Arc', native: 'USDC', priceId: 'coingecko:usd-coin', explorer: BLOCKSCAN, source: { kind: 'blockscout', base: 'https://arc.blockscout.com', fallback: 'arc-mainnet' } },
  { key: 'berachain', id: 80094, label: 'Berachain', native: 'BERA', priceId: 'coingecko:berachain-bera', explorer: 'https://berascan.com/tx/', source: A('berachain-mainnet') },
  { key: 'celo', id: 42220, label: 'Celo', native: 'CELO', priceId: 'coingecko:celo', explorer: 'https://celoscan.io/tx/', source: A('celo-mainnet') },
  { key: 'sonic', id: 146, label: 'Sonic', native: 'S', priceId: 'coingecko:sonic-3', explorer: 'https://sonicscan.org/tx/', source: { kind: 'etherscan' } },
  { key: 'megaeth', id: 4326, label: 'MegaETH', native: 'ETH', priceId: 'coingecko:ethereum', explorer: 'https://megaeth.blockscout.com/tx/', source: { kind: 'etherscan' } },
  { key: 'sei', id: 1329, label: 'Sei', native: 'SEI', priceId: 'coingecko:sei-network', explorer: 'https://seitrace.com/tx/', source: { kind: 'etherscan' } },
  { key: 'plume', id: 98866, label: 'Plume', native: 'PLUME', priceId: 'coingecko:plume', explorer: 'https://explorer.plume.org/tx/', source: { kind: 'blockscout', base: 'https://explorer.plume.org' } },
  { key: 'zksync', id: 324, label: 'zkSync', native: 'ETH', priceId: 'coingecko:ethereum', explorer: 'https://explorer.zksync.io/tx/', source: A('zksync-mainnet') },
  { key: 'mantle', id: 5000, label: 'Mantle', native: 'MNT', priceId: 'coingecko:mantle', explorer: 'https://mantlescan.xyz/tx/', source: { kind: 'etherscan' } },
  { key: 'unichain', id: 130, label: 'Unichain', native: 'ETH', priceId: 'coingecko:ethereum', explorer: 'https://uniscan.xyz/tx/', source: A('unichain-mainnet') },
  { key: 'abstract', id: 2741, label: 'Abstract', native: 'ETH', priceId: 'coingecko:ethereum', explorer: 'https://abscan.org/tx/', source: A('abstract-mainnet') },
  { key: 'ink', id: 57073, label: 'Ink', native: 'ETH', priceId: 'coingecko:ethereum', explorer: 'https://explorer.inkonchain.com/tx/', source: A('ink-mainnet') },
  { key: 'hyperevm', id: 999, label: 'HyperEVM', native: 'HYPE', priceId: 'coingecko:hyperliquid', explorer: 'https://hyperevmscan.io/tx/', source: A('hyperliquid-mainnet') },
  { key: 'worldchain', id: 480, label: 'World Chain', native: 'ETH', priceId: 'coingecko:ethereum', explorer: 'https://worldscan.org/tx/', source: A('worldchain-mainnet') },
  { key: 'linea', id: 59144, label: 'Linea', native: 'ETH', priceId: 'coingecko:ethereum', explorer: 'https://lineascan.build/tx/', source: A('linea-mainnet') },
  { key: 'scroll', id: 534352, label: 'Scroll', native: 'ETH', priceId: 'coingecko:ethereum', explorer: 'https://scrollscan.com/tx/', source: A('scroll-mainnet') },
  { key: 'gnosis', id: 100, label: 'Gnosis', native: 'xDAI', priceId: 'coingecko:xdai', explorer: 'https://gnosisscan.io/tx/', source: A('gnosis-mainnet') },
  { key: 'soneium', id: 1868, label: 'Soneium', native: 'ETH', priceId: 'coingecko:ethereum', explorer: BLOCKSCAN, source: A('soneium-mainnet') },
  { key: 'apechain', id: 33139, label: 'ApeChain', native: 'APE', priceId: 'coingecko:apecoin', explorer: 'https://apescan.io/tx/', source: A('apechain-mainnet') },
  { key: 'zora', id: 7777777, label: 'Zora', native: 'ETH', priceId: 'coingecko:ethereum', explorer: BLOCKSCAN, source: A('zora-mainnet') },
  { key: 'lens', id: 232, label: 'Lens', native: 'GHO', priceId: 'coingecko:gho', explorer: BLOCKSCAN, source: A('lens-mainnet') },
  { key: 'opbnb', id: 204, label: 'opBNB', native: 'BNB', priceId: 'coingecko:binancecoin', explorer: 'https://opbnb.bscscan.com/tx/', source: A('opbnb-mainnet', false) },
  { key: 'plasma', id: 9745, label: 'Plasma', native: 'XPL', priceId: 'coingecko:plasma', explorer: BLOCKSCAN, source: A('plasma-mainnet', false) },
  { key: 'metis', id: 1088, label: 'Metis', native: 'METIS', priceId: 'coingecko:metis-token', explorer: BLOCKSCAN, source: A('metis-mainnet', false) },
  { key: 'frax', id: 252, label: 'Fraxtal', native: 'frxETH', priceId: 'coingecko:ethereum', explorer: 'https://fraxscan.com/tx/', source: A('frax-mainnet', false) },
  { key: 'katana', id: 747474, label: 'Katana', native: 'ETH', priceId: 'coingecko:ethereum', explorer: BLOCKSCAN, source: A('katana-mainnet', false) },
  { key: 'ronin', id: 2020, label: 'Ronin', native: 'RON', priceId: 'coingecko:ronin', explorer: 'https://app.roninchain.com/tx/', source: A('ronin-mainnet') },
  { key: 'story', id: 1514, label: 'Story', native: 'IP', priceId: 'coingecko:story-2', explorer: BLOCKSCAN, source: A('story-mainnet') },
  { key: 'rootstock', id: 30, label: 'Rootstock', native: 'RBTC', priceId: 'coingecko:rootstock', explorer: BLOCKSCAN, source: A('rootstock-mainnet') },
  { key: 'solana', id: 0, label: 'Solana', native: 'SOL', priceId: 'coingecko:solana', explorer: 'https://solscan.io/tx/', source: { kind: 'solana' } },
  { key: 'shape', id: 360, label: 'Shape', native: 'ETH', priceId: 'coingecko:ethereum', explorer: BLOCKSCAN, source: A('shape-mainnet') }
];

export const EVM_CHAINS = CHAINS.filter((c) => c.source.kind !== 'solana');

const byKey = new Map(CHAINS.map((c) => [c.key, c]));
export const chainByKey = (k: ChainKey) => byKey.get(k) ?? { key: k, id: 0, label: k, native: '?', priceId: null, explorer: BLOCKSCAN, source: A(k, false) };
export const chainLabel = (k: ChainKey) => byKey.get(k)?.label ?? (k === 'hyperliquid' ? 'Hyperliquid' : k);

export const YEAR = 2026;
export const PERIOD_START = Date.UTC(YEAR, 0, 1) / 1000;
export const PERIOD_END = Date.UTC(YEAR + 1, 0, 1) / 1000;

/** Chain ids are confirmed at runtime from eth_chainId, so contract-name lookups use the real id. */
export function setChainId(k: ChainKey, id: number) {
  const c = byKey.get(k);
  if (c && id > 0) c.id = id;
}
