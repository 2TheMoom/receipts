import { fetchJson, throttled } from './http.ts';
import { chainByKey } from './chains.ts';
import { onchainLabel } from './onchain-names.ts';
import { acquireSlot, kvGet, kvSet } from './kv.ts';
import type { ChainKey } from './types.ts';

export type Kind = 'DEX' | 'Bridge' | 'Lending' | 'Staking' | 'NFT' | 'Identity' | 'Social' | 'Wallet' | 'Infra' | 'Token' | 'Other';
export interface Label { name: string; kind: Kind; source: string }

/**
 * Hand-checked addresses. Only addresses deployed at the same address everywhere, or pinned to a chain.
 * Anything not here is named from verified contract metadata (explorers / Sourcify).
 */
const CURATED: Record<string, Label & { chain?: ChainKey }> = {
  '0x000000000022d473030f116ddee9f6b43ac78ba3': { name: 'Permit2', kind: 'Infra', source: 'curated' },
  '0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad': { name: 'Uniswap', kind: 'DEX', source: 'curated' },
  '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae': { name: 'LI.FI', kind: 'Bridge', source: 'curated' },
  '0x89c6340b1a1f4b25d36cd8b063d49045caf3f818': { name: 'LI.FI', kind: 'Bridge', source: 'curated (Permit2Proxy)' },
  '0x3a23f943181408eac424116af7b7790c94cb97a5': { name: 'Bungee', kind: 'Bridge', source: 'curated' },
  '0x8431060c8e72793afada261e9dd0ab950e80894f': { name: 'PAAL AI', kind: 'Other', source: 'curated (StakingPool, token() = PAAL)', chain: 'ethereum' },
  '0xef4fb24ad0916217251f553c0596f8edc630eb66': { name: 'deBridge', kind: 'Bridge', source: 'curated' },
  '0x111111125421ca6dc452d289314280a0f8842a65': { name: '1inch', kind: 'DEX', source: 'curated' },
  '0x1111111254eeb25477b68fb85ed929f73a960582': { name: '1inch', kind: 'DEX', source: 'curated' },
  '0xdef1c0ded9bec7f1a1670819833240f027b25eff': { name: '0x', kind: 'DEX', source: 'curated' },
  '0x0000000000000068f116a894984e2db1123eb395': { name: 'OpenSea', kind: 'NFT', source: 'curated' },
  '0x0000000000c2d145a2526bd8c716263bfebe1a72': { name: 'OpenSea', kind: 'NFT', source: 'curated (Seaport TransferHelper)' },
  '0x29469395eaf6f95920e59f858042f0e28d98a20b': { name: 'Blur', kind: 'NFT', source: 'curated (Blend, NFT lending)', chain: 'ethereum' },
  // Aerodrome (Base) and Velodrome (Optimism): Voter.ve().token() reads AERO / VELO on-chain.
  '0x16613524e02ad97edfef371bc883f2f5d6c480a5': { name: 'Aerodrome', kind: 'DEX', source: 'curated (Voter)', chain: 'base' },
  '0x227f65131a261548b057215bb1d5ab2997964c7d': { name: 'Aerodrome', kind: 'DEX', source: 'curated (RewardsDistributor)', chain: 'base' },
  '0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4': { name: 'Aerodrome', kind: 'DEX', source: 'curated (VotingEscrow)', chain: 'base' },
  '0x41c914ee0c7e1a5edcd0295623e6dc557b5abf3c': { name: 'Velodrome', kind: 'DEX', source: 'curated (Voter)', chain: 'optimism' },
  '0x9d4736ec60715e71afe72973f7885dcbc21ea99b': { name: 'Velodrome', kind: 'DEX', source: 'curated (RewardsDistributor)', chain: 'optimism' },
  '0xfaf8fd17d9840595845582fcb047df13f006787d': { name: 'Velodrome', kind: 'DEX', source: 'curated (VotingEscrow)', chain: 'optimism' },
  // Hyperliquid's deposit bridge (contract "Bridge2"): sending USDC here on Arbitrum moves it onto HyperCore.
  '0x2df1c51e09aecf9cacb7bc98cb1742757f163df7': { name: 'Hyperliquid', kind: 'Bridge', source: 'curated (Bridge2)', chain: 'arbitrum' },
  '0x4c749d097832de2fecc989ce18fdc5f1bd76700c': { name: 'Xai', kind: 'Staking', source: 'curated (esXai)', chain: 'arbitrum' },
  '0xf9e08660223e2dbb1c0b28c82942ab6b5e38b8e5': { name: 'Xai', kind: 'Staking', source: 'curated (PoolFactory)', chain: 'arbitrum' },
  '0x00000000000000adc04c56bf30ac9d3c0aaf14dc': { name: 'OpenSea', kind: 'NFT', source: 'curated' },
  '0x5ff137d4b0fdcd49dca30c7cf57e578a026d2789': { name: 'Smart wallet (4337)', kind: 'Infra', source: 'curated' },
  '0x0000000071727de22e5e9d8baf0edac6f37da032': { name: 'Smart wallet (4337)', kind: 'Infra', source: 'curated' },
  '0xca11bde05977b3631167028862be2a173976ca11': { name: 'Multicall', kind: 'Infra', source: 'curated' },
  '0x4200000000000000000000000000000000000006': { name: 'WETH', kind: 'Token', source: 'curated' },
  '0xa5f565650890fba1824ee0f21ebbbf660a179934': { name: 'Relay', kind: 'Bridge', source: 'curated' },
  '0xf70da97812cb96acdf810712aa562db8dfa3dbef': { name: 'Relay', kind: 'Bridge', source: 'curated' },
  '0x80c67432656d59144ceff962e8faf8926599bcf8': { name: 'Orbiter', kind: 'Bridge', source: 'curated' },
  '0x391e7c679d29bd940d63be94ad22a25d25b5a604': { name: 'Gas.zip', kind: 'Bridge', source: 'curated' },
  // Across SpokePools
  '0x5c7bcd6e7de5423a257d81b442095a1a6ced35c5': { name: 'Across', kind: 'Bridge', source: 'curated', chain: 'ethereum' },
  '0x09aea4b2242abc8bb4bb78d537a67a245a7bec64': { name: 'Across', kind: 'Bridge', source: 'curated', chain: 'base' },
  '0xe35e9842fceaca96570b734083f4a58e8f7c5f2a': { name: 'Across', kind: 'Bridge', source: 'curated', chain: 'arbitrum' },
  '0x6f26bf09b1c792e3228e5467807a900a503c0281': { name: 'Across', kind: 'Bridge', source: 'curated', chain: 'optimism' },
  '0x9295ee1d8c5b022be115a2ad3c30c72e34e7f096': { name: 'Across', kind: 'Bridge', source: 'curated', chain: 'polygon' },
  // Canonical bridges, called on Ethereum
  '0x3154cf16ccdb4c6d922629664174b904d80f2c35': { name: 'Base Bridge', kind: 'Bridge', source: 'curated', chain: 'ethereum' },
  '0x49048044d57e1c92a77f79988d21fa8faf74e97e': { name: 'Base Bridge', kind: 'Bridge', source: 'curated', chain: 'ethereum' },
  '0x99c9fc46f92e8a1c0dec1b1747d010903e884be1': { name: 'OP Bridge', kind: 'Bridge', source: 'curated', chain: 'ethereum' },
  '0xbeb5fc579115071764c7423a4f12edde41f106ed': { name: 'OP Bridge', kind: 'Bridge', source: 'curated', chain: 'ethereum' },
  '0x4dbd4fc535ac27206064b68ffcf827b0a60bab3f': { name: 'Arbitrum Bridge', kind: 'Bridge', source: 'curated', chain: 'ethereum' },
  '0x72ce9c846789fdb6fc1f34ac4ad25dd9ef7031ef': { name: 'Arbitrum Bridge', kind: 'Bridge', source: 'curated', chain: 'ethereum' },
  // Aerodrome (Base)
  '0xcf77a3ba9a5ca399b7c97c74d54e5b1beb874e43': { name: 'Aerodrome', kind: 'DEX', source: 'curated', chain: 'base' }
};

const PATTERNS: [RegExp, string, Kind][] = [
  [/delegator|eip7702|7702/i, 'Your smart account', 'Wallet'],
  // Raw names of proxies arrive as "<Proxy> <Implementation>", so these match the last word.
  [/(^|\s)SingleOwnerMSCA$/i, 'Smart account', 'Wallet'], // Circle's modular smart account
  [/cctp/i, 'Circle CCTP', 'Bridge'], // e.g. CctpExtension (batched depositForBurn)
  [/feejuiceportal/i, 'Aztec', 'Bridge'], // Aztec's L1 portal that moves fee juice onto Aztec
  [/(^|\s)(Pull|Push)Split(Factory)?$/, 'Splits', 'Other'], // Splits v2 (0xSplits)
  [/wrappedtokengateway/i, 'Aave', 'Lending'], // Aave's ETH gateway
  [/(^|\s)MetaSwap$/, 'MetaMask Swaps', 'DEX'],
  [/(^|\s)MetaBridge$/, 'MetaMask Bridge', 'Bridge'],
  // USDT0 (LayerZero OFT for Tether): its adapter on Ethereum and the token elsewhere carry these names.
  [/(^|\s)O(Adapter)?Upgradeable$/, 'USDT0', 'Bridge'],
  [/permit2proxy/i, 'LI.FI', 'Bridge'],
  [/(^|\s)Hyp[A-Z]\w*|[Hh]yperlane|[Ww]arp[Rr]oute/, 'Hyperlane', 'Bridge'],
  [/merkldistributor|merkle?distributor|\bdistributor\b/i, 'Airdrop claims', 'Other'],
  [/seadrop/i, 'OpenSea', 'NFT'],
  [/teller|boringvault|veda/i, 'Veda', 'Lending'],
  [/fiattoken/i, 'USDC', 'Token'],
  [/spokepool|across/i, 'Across', 'Bridge'],
  [/relay(receiver|router|depository|approvalproxy)|relay\.link/i, 'Relay', 'Bridge'],
  [/stargate/i, 'Stargate', 'Bridge'],
  [/lifi|li\.fi/i, 'LI.FI', 'Bridge'],
  [/socket|bungee/i, 'Bungee', 'Bridge'],
  [/dlnsource|dlndestination|debridge/i, 'deBridge', 'Bridge'],
  [/orbiter/i, 'Orbiter', 'Bridge'],
  [/l2_ammwrapper|l1_ethbridge|hop protocol/i, 'Hop', 'Bridge'],
  [/synapse/i, 'Synapse', 'Bridge'],
  [/gas\.?zip/i, 'Gas.zip', 'Bridge'],
  [/mayan/i, 'Mayan', 'Bridge'],
  [/owlto/i, 'Owlto', 'Bridge'],
  [/rhino/i, 'Rhino.fi', 'Bridge'],
  [/universalrouter|swaprouter02|uniswap|v4router|nonfungiblepositionmanager/i, 'Uniswap', 'DEX'],
  [/aerodrome/i, 'Aerodrome', 'DEX'],
  [/velodrome/i, 'Velodrome', 'DEX'],
  [/aggregationrouter|1inch/i, '1inch', 'DEX'],
  [/exchangeproxy|zeroex|settler|allowanceholder/i, '0x', 'DEX'],
  [/metaaggregationrouter|kyber/i, 'KyberSwap', 'DEX'],
  [/openocean/i, 'OpenOcean', 'DEX'],
  [/odos/i, 'Odos', 'DEX'],
  [/augustus|paraswap/i, 'ParaSwap', 'DEX'],
  [/okx|dexrouter/i, 'OKX DEX', 'DEX'],
  [/gpv2settlement|cowswap/i, 'CoW Swap', 'DEX'],
  [/curve|stableswap/i, 'Curve', 'DEX'],
  [/balancer/i, 'Balancer', 'DEX'],
  [/pancake/i, 'PancakeSwap', 'DEX'],
  [/sushi/i, 'SushiSwap', 'DEX'],
  [/camelot/i, 'Camelot', 'DEX'],
  [/l2pool|aave/i, 'Aave', 'Lending'],
  [/morpho/i, 'Morpho', 'Lending'],
  [/comet|compound/i, 'Compound', 'Lending'],
  [/moonwell/i, 'Moonwell', 'Lending'],
  [/euler/i, 'Euler', 'Lending'],
  [/fluid/i, 'Fluid', 'Lending'],
  [/pendle/i, 'Pendle', 'Lending'],
  [/lido|steth/i, 'Lido', 'Staking'],
  [/etherfi|ether\.fi/i, 'ether.fi', 'Staking'],
  [/eigen/i, 'EigenLayer', 'Staking'],
  [/zora/i, 'Zora', 'NFT'],
  [/seaport|opensea/i, 'OpenSea', 'NFT'],
  [/blur/i, 'Blur', 'NFT'],
  [/magiceden/i, 'Magic Eden', 'NFT'],
  [/erc1155creator|erc721creator|manifold/i, 'Manifold', 'NFT'],
  [/thirdweb|droperc|drop1155/i, 'thirdweb', 'NFT'],
  [/registrarcontroller|basenames|ethregistrar|l2resolver|publicresolver|\bens\b/i, 'ENS / Basenames', 'Identity'],
  [/idgateway|keygateway|idregistry|storageregistry|farcaster/i, 'Farcaster', 'Social'],
  [/^ethos|\bethos(vote|review|vouch|profile|attestation)/i, 'Ethos', 'Social'],
  [/^legion|legion(sale|presale|prelisting)|preliquidsale/i, 'Legion', 'Other'],
  [/ctfexchange|polymarket/i, 'Polymarket', 'Other'],
  [/clanker/i, 'Clanker', 'Other'],
  [/gnosissafe|safeproxy|safel2/i, 'Safe', 'Wallet'],
  [/entrypoint/i, 'Smart wallet (4337)', 'Infra'],
  [/permit2/i, 'Permit2', 'Infra'],
  [/multicall/i, 'Multicall', 'Infra'],
  [/^weth|wrapped ether/i, 'WETH', 'Token']
];

export function classify(raw: string): Label | null {
  for (const [re, name, kind] of PATTERNS) if (re.test(raw)) return { name, kind, source: `name: ${raw}` };
  return null;
}

// ---------- name lookups ----------

const GENERIC_NAME = /^(contract|token|tokens|erc20|erc721|erc1155|nft|main|test|implementation|logic|router|swap ?router|wallet|vault|pool|factory|minter|airdrop|claim|staking|proxy|diamond|multisig|forwarder|executor|receiver|helper|lib|library)$/i;

async function etherscanName(chainId: number, addr: string): Promise<string | null> {
  const key = process.env.ETHERSCAN_API_KEY;
  if (!key) return null;
  const get = (a: string) =>
    throttled('etherscan', 240, async () => {
      await acquireSlot('etherscan', 4); // same shared budget as the tx lists
      return fetchJson(`https://api.etherscan.io/v2/api?chainid=${chainId}&module=contract&action=getsourcecode&address=${a}&apikey=${key}`, {}, {
        retries: 4,
        retryOn: (b) => b && b.status === '0' && /rate limit/i.test(String(b.result))
      });
    });
  const r: any = await get(addr);
  const row = Array.isArray(r.result) ? r.result[0] : null;
  if (!row || !row.ContractName) return null;
  if (row.Proxy === '1' && row.Implementation) {
    const impl: any = await get(row.Implementation);
    const implName = Array.isArray(impl.result) ? impl.result[0]?.ContractName : null;
    if (implName) return `${row.ContractName} ${implName}`;
  }
  return row.ContractName;
}

async function blockscoutName(base: string, addr: string): Promise<string | null> {
  const r: any = await throttled('blockscout:optimism', 450, () => fetchJson(`${base}/api/v2/addresses/${addr}`, {}, { retries: 5 })).catch(() => null);
  if (!r || !r.is_contract) return r?.public_tags?.[0]?.display_name ?? r?.metadata?.tags?.[0]?.name ?? null;
  const parts = [r.name, ...(r.implementations ?? []).map((i: any) => i.name), ...((r.metadata?.tags ?? []).map((t: any) => t.name))].filter(Boolean);
  return parts.length ? parts.join(' ') : null;
}

async function sourcifyName(chainId: number, addr: string): Promise<string | null> {
  const r: any = await throttled('sourcify', 120, () =>
    fetchJson(`https://sourcify.dev/server/v2/contract/${chainId}/${addr}?fields=compilation,proxyResolution`, {}, { retries: 1 })
  ).catch(() => null);
  if (!r || !r.compilation) return null;
  const impls = (r.proxyResolution?.implementations ?? []).map((i: any) => i.name).filter(Boolean);
  return [r.compilation.name, ...impls].join(' ');
}

/** Verified contract name for an address, trying the best source for its chain, then the same address elsewhere. */
async function lookupName(chain: ChainKey, addr: string): Promise<string | null> {
  // Shared cache (Upstash on Vercel): names for 30 days; "no name yet" only for 1 day, so contracts verified later get picked up.
  const k = `name:${chain}:${addr}`;
  const hit = await kvGet<{ n: string | null }>(k);
  if (hit) return hit.n;
  const name = await lookupNameUncached(chain, addr);
  await kvSet(k, { n: name }, name ? 60 * 60 * 24 * 30 : 60 * 60 * 24);
  return name;
}

async function lookupNameUncached(chain: ChainKey, addr: string): Promise<string | null> {
  const id = chainByKey(chain).id;
  let name: string | null = null;
  try {
    const cfg = chainByKey(chain);
    if (cfg.source.kind === 'etherscan') name = await etherscanName(id, addr);
    else name = await sourcifyName(id, addr);
    // Etherscan's free tier serves verified contract names on many more chains than it serves tx lists
    // (HyperEVM, BNB, Avalanche, Monad, Berachain, Linea, Unichain, Abstract...): ask the chain's own explorer.
    if (!name && cfg.source.kind !== 'etherscan' && id > 0) name = await etherscanName(id, addr);
    // Many protocols deploy at the same address on every chain: borrow the name from a chain we can read.
    if (!name && cfg.source.kind !== 'etherscan') name = (await etherscanName(1, addr)) ?? (await etherscanName(42161, addr));
    // Optimism's explorer has a tight hourly quota, so it is the last resort.
    if (!name && chain === 'optimism') name = await blockscoutName('https://explorer.optimism.io', addr);
  } catch {
    name = null;
  }
  return name;
}

export function curated(chain: ChainKey, addr: string): Label | null {
  const hit = CURATED[addr];
  if (!hit) return null;
  if (hit.chain && hit.chain !== chain) return null;
  return { name: hit.name, kind: hit.kind, source: hit.source };
}

const PROXY_WORD = /^(transparentupgradeableproxy|erc1967proxy|beaconproxy|upgradeablebeacon|proxy|adminupgradeabilityproxy|initializableimmutableadminupgradeabilityproxy|ownedupgradeabilityproxy|optimizedtransparentupgradeableproxy|.*proxy)$/i;

/** Drops generic proxy contract names so "ERC1967Proxy SpokePool" shows as "SpokePool". */
function displayName(raw: string): string | null {
  const words = raw.split(/\s+/).filter((w) => w && !PROXY_WORD.test(w));
  return words.length ? words[words.length - 1] : null;
}

const ALCHEMY_SLUG: Record<string, string> = { ethereum: 'eth-mainnet', arbitrum: 'arb-mainnet', polygon: 'polygon-mainnet', optimism: 'opt-mainnet' };
function rpcFor(chain: ChainKey): string | null {
  const key = process.env.ALCHEMY_API_KEY?.trim();
  const src = chainByKey(chain).source;
  const slug = src.kind === 'alchemy' ? src.slug : ALCHEMY_SLUG[chain];
  return key && slug ? `https://${slug}.g.alchemy.com/v2/${key}` : null;
}
const IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';

/** EIP-1967 implementation address, for proxies whose explorer entry has no implementation name. */
async function implementationOf(chain: ChainKey, addr: string): Promise<string | null> {
  const url = rpcFor(chain);
  if (!url) return null;
  const r: any = await throttled(`rpc:${chain}`, 60, () =>
    fetchJson(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getStorageAt', params: [addr, IMPL_SLOT, 'latest'] }) }, { retries: 2 })
  ).catch(() => null);
  const word = r?.result;
  if (!word || /^0x0*$/.test(word)) return null;
  return ('0x' + word.slice(-40)).toLowerCase();
}

/** Solana program ids (case-sensitive base58). */
const SOL_PROGRAMS: Record<string, Label> = {
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: { name: 'Jupiter', kind: 'DEX', source: 'program' },
  JUP4Fb2cqiRUcaTHdrPC8h2gNsA2ETXiPDD33WcGuJB: { name: 'Jupiter', kind: 'DEX', source: 'program' },
  '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8': { name: 'Raydium', kind: 'DEX', source: 'program' },
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: { name: 'Raydium', kind: 'DEX', source: 'program' },
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: { name: 'Raydium', kind: 'DEX', source: 'program' },
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: { name: 'Orca', kind: 'DEX', source: 'program' },
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: { name: 'Meteora', kind: 'DEX', source: 'program' },
  Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB: { name: 'Meteora', kind: 'DEX', source: 'program' },
  '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P': { name: 'pump.fun', kind: 'DEX', source: 'program' },
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: { name: 'PumpSwap', kind: 'DEX', source: 'program' },
  KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD: { name: 'Kamino', kind: 'Lending', source: 'program' },
  dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH: { name: 'Drift', kind: 'DEX', source: 'program' },
  MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA: { name: 'marginfi', kind: 'Lending', source: 'program' },
  MarBmsSgKXdrN1egZf5sqe1TMai9K1rChYNDJgjq7aD: { name: 'Marinade', kind: 'Staking', source: 'program' },
  SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy: { name: 'Stake pools', kind: 'Staking', source: 'program' },
  Stake11111111111111111111111111111111111111: { name: 'Native staking', kind: 'Staking', source: 'program' },
  TSWAPaqyCSx2KABk68Shruf4rp7CxcNi8hAsbdwmHbN: { name: 'Tensor', kind: 'NFT', source: 'program' },
  M2mx93ekt1fmXSVkTrUL9xVFHkmME8HTUi5Cyc5aF7K: { name: 'Magic Eden', kind: 'NFT', source: 'program' },
  wormDTUJ6AWPNvk59vGQbDvGJmqbDTdgWgAqcLBCgUb: { name: 'Wormhole', kind: 'Bridge', source: 'program' },
  worm2ZoG2kUd4vFXhvjh93UUH596ayRfgQ2MgjNMTth: { name: 'Wormhole', kind: 'Bridge', source: 'program' },
  src5qyZHqTqecJV4aY6Cb6zDZLMDzrDKKezs22MPHr4: { name: 'deBridge', kind: 'Bridge', source: 'program' },
  dst5MGcFPoBeREFAA5E3tU5ij8m5uVYwkzkSAbsLbNo: { name: 'deBridge', kind: 'Bridge', source: 'program' },
  BLZRi6frs4X4DNLw56V4EXai1b6QVESN1BhHBTYM9VcY: { name: 'Mayan', kind: 'Bridge', source: 'program' },
  // LI.FI's Solana program (logs "LI.FI TX: 0x…"; confirmed on jumper.xyz/scan). The per-tx bridge (Mayan, Relay)
  // and the Jumper app come from the tx itself in sources/solana.ts; this is only the fallback name.
  '3i5JeuZuUxeKtVysUnwQNGerJP2bSMX9fTFfS4Nxe3Br': { name: 'Jumper', kind: 'DEX', source: 'LI.FI Solana program' },
  metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s: { name: 'Metaplex', kind: 'NFT', source: 'program' }
};

export async function labelFor(chain: ChainKey, addr: string): Promise<Label | null> {
  if (chain === 'solana') {
    if (SOL_PROGRAMS[addr]) return SOL_PROGRAMS[addr];
    const { solanaProgramName } = await import('./sources/solana.ts');
    const n = await solanaProgramName(addr);
    if (!n) return null;
    if (/merkle|distributor|airdrop/i.test(n)) return { name: 'Airdrop claims', kind: 'Other', source: `idl: ${n}` };
    return classify(n) ?? { name: n.replace(/_/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase()), kind: 'Other', source: `idl: ${n}` };
  }
  const fixed = curated(chain, addr);
  if (fixed) return fixed;
  let raw = await lookupName(chain, addr);
  if (raw && !displayName(raw)) {
    const impl = await implementationOf(chain, addr);
    if (impl) {
      const fixedImpl = curated(chain, impl);
      if (fixedImpl) return fixedImpl;
      const implName = await lookupName(chain, impl);
      if (implName) raw = `${raw} ${implName}`;
    }
  }
  if (!raw) return null;
  // Vault engines and lending forks: ask the chain which product this really is.
  const onchain = await onchainLabel(chain, addr, raw);
  if (onchain) return onchain;
  const hit = classify(raw);
  if (hit) return hit;
  const name = displayName(raw);
  // Placeholder names ("Contract", "Token", "ERC20", "Main"...) say nothing about the app: treat as unnamed.
  if (!name || GENERIC_NAME.test(name)) return null;
  // "StakingVaultManager" -> "Staking Vault Manager" (keeps acronyms like "ERC" or "V3" together)
  const readable = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  return { name: readable, kind: 'Other', source: `name: ${raw}` };
}

export const SELECTORS: Record<string, string> = {
  '0x095ea7b3': 'approve',
  '0xa9059cbb': 'transfer',
  '0x23b872dd': 'transferFrom',
  '0xa22cb465': 'setApprovalForAll',
  '0x3593564c': 'swap',
  '0x24856bc3': 'swap',
  '0xd0e30db0': 'wrap',
  '0x2e1a7d4d': 'unwrap',
  '0x5ae401dc': 'multicall',
  '0xac9650d8': 'multicall',
  '0x1fad948c': 'smart wallet op',
  '0x765e827f': 'smart wallet op'
};
