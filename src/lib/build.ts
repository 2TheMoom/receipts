import { createPublicClient, getAddress, http, isAddress, toCoinType } from 'viem';
import { base, mainnet } from 'viem/chains';
import { normalize } from 'viem/ens';
import { EVM_CHAINS as CHAINS, PERIOD_END, PERIOD_START } from './chains.ts';
import { fetchSolana, resolveSolana, SOLANA_ADDRESS } from './sources/solana.ts';
import { fetchExplorerChain } from './sources/explorer.ts';
import { fetchAlchemyChain } from './sources/alchemy.ts';
import { fetchHyperCore } from './sources/hypercore.ts';
import { mapLimit } from './http.ts';
import { kvGet, kvSet } from './kv.ts';
import { attachEvents, monthlyNonceCounts } from './rpc.ts';
import { loadPrices } from './prices.ts';
import { compute } from './compute.ts';
import { settleBy, withDeadline } from './deadline.ts';
import type { ChainData, ChainKey, Progress, ReceiptData } from './types.ts';

const ethClient = () =>
  createPublicClient({
    chain: mainnet,
    transport: http(process.env.ALCHEMY_API_KEY ? `https://eth-mainnet.g.alchemy.com/v2/${process.env.ALCHEMY_API_KEY}` : 'https://ethereum-rpc.publicnode.com')
  });

export async function resolveInput(input: string): Promise<{ address: string; name: string | null; solana?: boolean }> {
  const q = input.trim();
  const isSns = /\.sol$/i.test(q);
  if (SOLANA_ADDRESS.test(q) || isSns) return { address: await resolveSolana(q), name: isSns ? q.toLowerCase() : null, solana: true };
  const client = ethClient();
  // strict:false accepts all-lowercase / all-uppercase addresses (no EIP-55 checksum), which people paste too.
  if (isAddress(q, { strict: false })) {
    const address = getAddress(q);
    // ENS primary name first, then a Basename (ENSIP-19 reverse record for Base, via mainnet's universal resolver).
    const name =
      (await client.getEnsName({ address }).catch(() => null)) ??
      (await client.getEnsName({ address, coinType: toCoinType(base.id) }).catch(() => null));
    return { address, name };
  }
  if (!/^[^\s]+\.[a-z]+$/i.test(q)) throw new Error('Enter an ENS name, a Basename, a .sol name, or an EVM or Solana address.');
  const address = await client.getEnsAddress({ name: normalize(q) });
  if (!address) throw new Error(`${q} does not resolve to an address.`);
  return { address: getAddress(address), name: q.toLowerCase() };
}

// All measured from when the request arrived (Vercel's 300s clock), not from when the scan started.
const SOFT_DEADLINE_MS = 185_000; // readers stop fetching detail
const HARD_DEADLINE_MS = 230_000; // a chain still running is dropped (pricing + naming need the rest)
const NAMING_DEADLINE_MS = 245_000; // contract naming stops looking things up
export const FETCH_DEADLINE_MS = 265_000; // no outside call runs past this (see deadline.ts), so the receipt is saved before 300s
const TTL = 60 * 60 * 6; // 6 hours: a year of history barely moves; ?fresh=1 forces a rescan
const LAST_TTL = 60 * 60 * 24 * 60; // "last printed" copy for share cards: 60 days
const readCache = (address: string) => kvGet<ReceiptData>(`receipt:v2:${address.toLowerCase()}`);
/** Live copy (6h, drives rescans) + last-printed copy (60 days, drives share cards so they never wait on a scan). */
async function saveReceipt(key: string, d: ReceiptData, ttl: number) {
  await Promise.all([kvSet(`receipt:v2:${key}`, d, ttl), kvSet(`receipt:last:${key}`, d, LAST_TTL)]);
}
const writeCache = (d: ReceiptData) => saveReceipt(d.address.toLowerCase(), d, TTL);

/**
 * For share cards and link previews: the freshest receipt we already have, of any age. Never starts a scan,
 * so a bot fetching a card gets an answer in milliseconds. Null if this address has never been printed.
 */
export async function lastPrintedReceipt(input: string): Promise<{ data: ReceiptData | null; label: string }> {
  const { address, name, solana } = await resolveInput(input);
  const key = (solana ? `sol:${address}` : address).toLowerCase();
  const data = (await kvGet<ReceiptData>(`receipt:v2:${key}`)) ?? (await kvGet<ReceiptData>(`receipt:last:${key}`));
  return { data, label: name ?? `${address.slice(0, 6)}…${address.slice(-4)}` };
}

export async function buildReceipt(
  input: string,
  onProgress: (p: Progress) => void = () => {},
  opts: { fresh?: boolean; admit?: () => Promise<() => void>; startedAt?: number } = {}
): Promise<ReceiptData> {
  const t0 = opts.startedAt ?? Date.now();
  const { address, name, solana } = await resolveInput(input);
  onProgress({ type: 'resolve', input, address, name });
  if (!opts.fresh) {
    const cached = await readCache(solana ? `sol:${address}` : address);
    if (cached) {
      for (const c of cached.coverage) onProgress({ type: 'chain', chain: c.chain, status: c.failed ? 'failed' : 'done', count: c.signed });
      return cached;
    }
  }
  // A new scan costs RPC credits: the caller's rate limiter decides whether it may start.
  const release = opts.admit ? await opts.admit() : () => {};
  try {
    return await withDeadline(t0 + FETCH_DEADLINE_MS, () => (solana ? buildSolana(address, name, onProgress, t0) : scanEvm(address, name, onProgress, t0)));
  } finally {
    release();
  }
}

async function scanEvm(address: string, name: string | null, onProgress: (p: Progress) => void, t0: number): Promise<ReceiptData> {
  const failed: ChainKey[] = [];
  const ALCHEMY_FALLBACK: Record<string, string> = { ethereum: 'eth-mainnet', arbitrum: 'arb-mainnet', polygon: 'polygon-mainnet' };
  // Vercel stops the function at 300s. Past the soft deadline readers stop fetching detail and return what they
  // have (counts stay exact); a chain still running at the hard deadline is dropped so the receipt always prints.
  const stopAt = t0 + SOFT_DEADLINE_MS;
  const year = new Date(PERIOD_START * 1000).getUTCFullYear();
  const readChain = async (cfg: (typeof CHAINS)[number]): Promise<ChainData | null> => {
    onProgress({ type: 'chain', chain: cfg.key, status: 'reading' });
    const note = (n: string) => onProgress({ type: 'chain', chain: cfg.key, status: 'reading', note: n });
    const work = async (): Promise<ChainData> => {
      let d: ChainData;
      if (cfg.source.kind === 'alchemy') d = await fetchAlchemyChain(cfg, address, PERIOD_START, PERIOD_END, note, undefined, stopAt);
      else {
        try {
          d = await fetchExplorerChain(cfg, address, PERIOD_START, PERIOD_END, stopAt);
          await attachEvents(cfg.key, d.txs, stopAt);
        } catch (e) {
          // Explorer down or rate-limited: fall back to Alchemy (exact count + transfers).
          const slug = cfg.source.kind === 'blockscout' ? cfg.source.fallback : ALCHEMY_FALLBACK[cfg.key];
          if (!slug) throw e;
          note(`explorer busy (${String((e as Error).message).slice(0, 90)}), using Alchemy`);
          d = await fetchAlchemyChain(cfg, address, PERIOD_START, PERIOD_END, note, { slug, transfers: true }, stopAt);
        }
      }
      // Only part of the list itemized (whales): take the monthly rhythm, and the total, from the nonce instead.
      // Explorer lists are also checked against the nonce, since an explorer can end a list early without saying so.
      // Alchemy's count is nonce-exact already. Gaps of 3 or fewer are left alone on complete lists: sponsored
      // 7702 upgrades bump the nonce without being txs.
      const explorer = d.source !== 'Alchemy';
      if (d.partial || (explorer && d.signedCount > 0)) {
        const monthly = await monthlyNonceCounts(cfg.key, address, year);
        const exact = monthly ? monthly.reduce((s, v) => s + v, 0) - (d.authNonces ?? 0) : 0;
        if (monthly && d.partial) {
          d.monthly = monthly;
          if (explorer) d.signedCount = Math.max(d.txs.length, exact);
        } else if (monthly && exact - d.txs.length > Math.max(3, d.txs.length * 0.01)) {
          note(`explorer list ended early: ${d.txs.length} of ${exact} txs`);
          d.monthly = monthly;
          d.signedCount = exact;
          d.partial = true;
        }
      }
      return d;
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const d = await Promise.race([
        work(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timed out')), Math.max(1000, t0 + HARD_DEADLINE_MS - Date.now()));
        })
      ]);
      onProgress({ type: 'chain', chain: cfg.key, status: 'done', count: d.signedCount });
      return d;
    } catch (e) {
      failed.push(cfg.key);
      onProgress({ type: 'chain', chain: cfg.key, status: 'failed', note: String((e as Error).message).slice(0, 140) });
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
  const explorerChains = CHAINS.filter((c) => c.source.kind !== 'alchemy');
  const alchemyChains = CHAINS.filter((c) => c.source.kind === 'alchemy');
  const [ex, al, hyperliquid] = await Promise.all([
    Promise.all(explorerChains.map(readChain)),
    mapLimit(alchemyChains, 8, readChain),
    settleBy(fetchHyperCore(address, PERIOD_START, PERIOD_END), t0 + HARD_DEADLINE_MS, null)
  ]);
  if (hyperliquid) onProgress({ type: 'chain', chain: 'hyperliquid', status: 'done', count: hyperliquid.trades, note: 'trades' });
  const results = [...ex, ...al].filter((d): d is ChainData => !!d && d.signedCount > 0);
  onProgress({ type: 'step', label: 'pricing gas' });
  const prices = await loadPrices(PERIOD_START, results.map((d) => d.chain));
  const data = await compute(address, name, results, failed, prices, hyperliquid, CHAINS.length, { from: PERIOD_START, to: PERIOD_END }, (label) =>
    onProgress({ type: 'step', label }),
    t0 + NAMING_DEADLINE_MS
  );
  // A chain that failed is retried sooner: cache for 15 minutes instead of 6 hours.
  if (!failed.length) await writeCache(data);
  else await saveReceipt(address.toLowerCase(), data, 15 * 60);
  return data;
}

async function buildSolana(address: string, name: string | null, onProgress: (p: Progress) => void, t0: number): Promise<ReceiptData> {
  onProgress({ type: 'chain', chain: 'solana', status: 'reading' });
  let d: ChainData;
  try {
    d = await fetchSolana(address, PERIOD_START, PERIOD_END, (note) => onProgress({ type: 'chain', chain: 'solana', status: 'reading', note }), t0 + SOFT_DEADLINE_MS);
  } catch (e) {
    onProgress({ type: 'chain', chain: 'solana', status: 'failed', note: String((e as Error).message).slice(0, 140) });
    throw e;
  }
  onProgress({ type: 'chain', chain: 'solana', status: 'done', count: d.signedCount });
  const prices = await loadPrices(PERIOD_START, ['solana']);
  const data = await compute(address, name, d.signedCount ? [d] : [], [], prices, null, 1, { from: PERIOD_START, to: PERIOD_END }, (label) => onProgress({ type: 'step', label }), t0 + NAMING_DEADLINE_MS);
  await saveReceipt(`sol:${address}`.toLowerCase(), data, TTL);
  return data;
}
