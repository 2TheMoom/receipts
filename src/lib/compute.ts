import { chainByKey } from './chains.ts';
import { labelFor, curated, SELECTORS, type Label } from './labels.ts';
import { STABLES, knownTokenPrices, tokenPricesAt, type Prices } from './prices.ts';
import { VEDA_UNRESOLVED } from './onchain-names.ts';
import { mapLimit } from './http.ts';
import { contractCreators } from './sources/explorer.ts';
import type { ChainData, ChainKey, ReceiptData, Tx, TokenMove } from './types.ts';


const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const dayKey = (ts: number) => new Date(ts * 1000).toISOString().slice(0, 10);
const fmtDate = (ts: number) => {
  const d = new Date(ts * 1000);
  return `${String(d.getUTCDate()).padStart(2, '0')} ${MON[d.getUTCMonth()]}`;
};
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const fmtAmt = (n: number) => (n >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 0 }) : n >= 1 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(Number(n.toPrecision(2))));

/** Bridge front ends: they count as apps, while trips go to the bridge their events name. */
const BRIDGE_FRONTENDS = new Set(['MetaMask Bridge']);

export async function compute(
  address: string,
  name: string | null,
  chains: ChainData[],
  failed: ChainKey[],
  prices: Prices,
  hyperliquid: ReceiptData['hyperliquid'],
  chainsScanned: number,
  period: { from: number; to: number },
  onStep?: (s: string) => void,
  stopAt = Infinity // past this, contracts are named from what's already known (curated or cached), no new lookups
): Promise<ReceiptData> {
  const late = () => Date.now() > stopAt;
  const txs: Tx[] = chains.flatMap((c) => c.txs).sort((a, b) => a.ts - b.ts);
  const moves: TokenMove[] = chains.flatMap((c) => c.moves);
  const movesByHash = new Map<string, TokenMove[]>();
  for (const m of moves) movesByHash.set(`${m.chain}:${m.hash}`, [...(movesByHash.get(`${m.chain}:${m.hash}`) ?? []), m]);
  const nativeOf = (c: ChainKey) => chainByKey(c).native;
  const weiToUsd = (wei: string, c: ChainKey, ts: number) => (Number(BigInt(wei)) / 1e18) * prices.usd(c, ts);

  // ---- labels for every contract the wallet called ----
  onStep?.('naming the contracts you used');
  const tokenSet = new Set(moves.filter((m) => m.token !== 'native').map((m) => `${m.chain}:${m.token}`));
  const targets = new Map<string, { chain: ChainKey; addr: string; plain: boolean; n: number; erc20: boolean }>();
  // transfer / approve / transferFrom, and NFT setApprovalForAll / safeTransferFrom: the target is a token or a
  // collection the wallet holds, not an app it used.
  const ERC20_CALLS = new Set(['0xa9059cbb', '0x095ea7b3', '0x23b872dd', '0xa22cb465', '0x42842e0e', '0xb88d4fde']);
  for (const t of txs) {
    if (!t.to) continue;
    const k = `${t.chain}:${t.to}`;
    const prev = targets.get(k);
    const erc20 = (prev ? prev.erc20 : true) && !!t.selector && ERC20_CALLS.has(t.selector);
    targets.set(k, { chain: t.chain, addr: t.to, plain: (prev ? prev.plain : true) && !t.selector, n: (prev?.n ?? 0) + 1, erc20 });
  }
  // A whale's token-transfer list can be capped before it reaches every token the wallet called: catch those too.
  for (const [k, v] of targets) if (v.erc20) tokenSet.add(k);
  const labels = new Map<string, Label | null>();
  // Time budget: name only the 60 most-used contracts (plus known addresses, which cost nothing). A wallet like
  // vitalik.eth touches hundreds of one-off contracts; naming them all took longer than the 300s request limit.
  const NAME_BUDGET = 60;
  const ranked = [...targets.entries()].sort((a, b) => b[1].n - a[1].n);
  const lookupSet = new Set(ranked.filter(([k]) => !tokenSet.has(k)).slice(0, NAME_BUDGET).map(([k]) => k));
  await mapLimit(ranked, 4, async ([k, v]) => {
    if (!tokenSet.has(k) && !v.plain && !lookupSet.has(k)) {
      labels.set(k, curated(v.chain, v.addr));
      return;
    }
    if (tokenSet.has(k)) {
      const sym = moves.find((m) => `${m.chain}:${m.token}` === k)?.symbol ?? 'token';
      labels.set(k, { name: sym, kind: 'Token', source: 'token transfers' });
      return;
    }
    // Plain sends go to people, not apps: only label them when the address is a known bridge deposit address.
    labels.set(k, v.plain || late() ? curated(v.chain, v.addr) : await labelFor(v.chain, v.addr).catch(() => curated(v.chain, v.addr)));
  });
  // A wallet's own contracts aren't apps it used. For the most-called contracts we only know by raw name (or not at
  // all), ask the explorer who deployed them; one call covers 5 and the answer is cached for good.
  const me0 = address.toLowerCase();
  const suspects = ranked
    .filter(([k, v]) => !tokenSet.has(k) && !v.plain && v.addr !== me0)
    .filter(([k]) => { const l = labels.get(k); return !l || (l.kind === 'Other' && l.source.startsWith('name:')); })
    .slice(0, 10);
  const byChainSuspects = new Map<ChainKey, string[]>();
  for (const [, v] of suspects) byChainSuspects.set(v.chain, [...(byChainSuspects.get(v.chain) ?? []), v.addr]);
  await Promise.all(
    [...byChainSuspects.entries()].map(async ([chain, addrs]) => {
      const creators = late() ? new Map<string, string>() : await contractCreators(chainByKey(chain), addrs).catch(() => new Map<string, string>());
      for (const a of addrs) if (creators.get(a) === me0) labels.set(`${chain}:${a}`, { name: 'Your own contract', kind: 'Wallet', source: 'deployed by this wallet' });
    })
  );
  // Veda withdrawal queues / proxy tellers don't say which vault they serve: credit the vault app this wallet used most.
  const vedaUse = new Map<string, number>();
  for (const t of txs) {
    const l = t.to ? labels.get(`${t.chain}:${t.to}`) : null;
    if (l?.source.startsWith('veda:') && l.name !== VEDA_UNRESOLVED) vedaUse.set(l.name, (vedaUse.get(l.name) ?? 0) + 1);
  }
  const vedaMain = [...vedaUse.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (vedaMain) for (const [k, l] of labels) if (l?.name === VEDA_UNRESOLVED) labels.set(k, { ...l, name: vedaMain });
  const me = address.toLowerCase();
  const SELF: Label = { name: 'Your smart account', kind: 'Wallet', source: 'self call (EIP-7702)' };
  const direct = (t: Tx): Label | null => (!t.to ? null : t.to === me ? SELF : labels.get(`${t.chain}:${t.to}`) ?? null);

  // Smart-account batches, Permit2 and 4337 calls hide the real app: look at where the money went instead.
  const PASS = new Set(['Wallet', 'Infra']);
  const ZERO = '0x0000000000000000000000000000000000000000';
  const TRANSFER = '0xa9059cbb';
  // Also look through plain token transfers: sending USDC straight to a bridge deposit address is a bridge.
  const opaque = txs.filter((t) => t.selector && (!direct(t) || PASS.has(direct(t)!.kind) || (direct(t)!.kind === 'Token' && t.selector === TRANSFER)));
  const cpFreq = new Map<string, number>();
  for (const t of opaque)
    for (const m of movesByHash.get(`${t.chain}:${t.hash}`) ?? []) {
      if (!m.counterparty || m.counterparty === me || m.counterparty === ZERO || tokenSet.has(`${m.chain}:${m.counterparty}`)) continue;
      const k = `${m.chain}:${m.counterparty}`;
      cpFreq.set(k, (cpFreq.get(k) ?? 0) + 1);
    }
  const cpLabels = new Map<string, Label | null>();
  await mapLimit([...cpFreq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 80), 4, async ([k]) => {
    const [chain, addr] = k.split(':') as [ChainKey, string];
    cpLabels.set(k, labels.get(k) ?? (late() ? curated(chain, addr) : await labelFor(chain, addr).catch(() => curated(chain, addr))));
  });
  const effective = new Map<string, Label>();
  for (const t of opaque) {
    for (const m of movesByHash.get(`${t.chain}:${t.hash}`) ?? []) {
      const l = cpLabels.get(`${m.chain}:${m.counterparty}`);
      if (l && !['Token', 'Infra', 'Wallet'].includes(l.kind)) {
        effective.set(`${t.chain}:${t.hash}`, l);
        break;
      }
    }
  }
  // Aggregators like LI.FI both bridge and swap: tokens coming back on the same chain means it was a swap.
  // On Solana, SOL coming back (beyond rent dust) also means a swap; on EVM native refunds are common, so tokens only.
  const swappedBack = (t: Tx) =>
    (movesByHash.get(`${t.chain}:${t.hash}`) ?? []).some(
      (m) => m.dir === 'in' && m.kind === 'erc20' && m.amount > 0 && (m.token !== 'native' || (t.chain === 'solana' && m.amount > 0.01))
    );
  const labelOf = (t: Tx): Label | null => {
    const l = effective.get(`${t.chain}:${t.hash}`) ?? direct(t);
    return l && l.kind === 'Bridge' && swappedBack(t) ? { ...l, kind: 'DEX' } : l;
  };
  // Events beat addresses: LI.FI names the app that sent the tx (e.g. Jumper) and the bridge that carried it.
  const lifiOf = (t: Tx) => t.events?.find((e) => e.kind === 'lifi-bridge' || e.kind === 'lifi-swap');
  /** The app the wallet used (for top dapps). */
  const appOf = (t: Tx): Label | null => {
    const lifi = lifiOf(t);
    if (lifi?.app) return { name: lifi.app, kind: lifi.kind === 'lifi-bridge' ? 'Bridge' : 'DEX', source: 'LI.FI event' };
    return labelOf(t) ?? (t.appHint ? { name: t.appHint.name, kind: t.appHint.kind, source: 'behavior' } : null);
  };
  /** The bridge protocol that carried the funds, if this tx was a bridge. */
  const bridgeOf = (t: Tx): string | null => {
    const lifi = t.events?.find((e) => e.kind === 'lifi-bridge');
    if (lifi?.bridge) return lifi.bridge;
    if (lifiOf(t)) return null; // a LI.FI swap, not a bridge
    const l = labelOf(t);
    const ev = t.events?.find((e) => e.kind === 'bridge');
    // A bridge front end (e.g. MetaMask Bridge) gets app credit; the trip goes to the bridge that carried it.
    if (l?.kind === 'Bridge') return BRIDGE_FRONTENDS.has(l.name) && ev?.bridge ? ev.bridge : l.name;
    return ev?.bridge && !swappedBack(t) ? ev.bridge : null;
  };
  const signed = new Set(txs.map((t) => `${t.chain}:${t.hash}`));

  const describe = (t: Tx): string => {
    const l = labelOf(t);
    const sel = t.selector ? SELECTORS[t.selector] : null;
    if (t.created) return 'Deployed a contract';
    if (bridgeOf(t)) return 'Bridged';
    if (appOf(t)?.name === 'Airdrop claims') return 'Claimed';
    if (!t.selector) return 'Sent';
    if (lifiOf(t)?.kind === 'lifi-swap') return 'Swapped';
    if (sel === 'approve' || sel === 'setApprovalForAll') return 'Approved';
    if (l?.kind === 'DEX' || sel === 'swap') return 'Swapped';
    if (l?.kind === 'Token' && sel === 'transfer') return 'Sent';
    if (l?.kind === 'NFT') return 'Minted or traded';
    if (l?.kind === 'Lending') return 'Lent or borrowed';
    if (sel === 'wrap') return 'Wrapped';
    const ms = movesByHash.get(`${t.chain}:${t.hash}`) ?? [];
    const outs = ms.some((m) => m.dir === 'out') || BigInt(t.valueWei) > 0n;
    const ins = ms.some((m) => m.dir === 'in');
    if (outs && ins) return 'Swapped';
    if (ins) return ms.some((m) => m.mint && m.kind !== 'erc20') ? 'Minted' : 'Claimed';
    if (outs) return 'Sent';
    const m = t.method || sel;
    return m ? m.charAt(0).toUpperCase() + m.slice(1) : 'Called a contract';
  };

  // ---- 01 first tx ----
  const f = txs[0];
  let firstTx: ReceiptData['firstTx'] = null;
  if (f) {
    const ms = movesByHash.get(`${f.chain}:${f.hash}`) ?? [];
    const outs = ms.filter((m) => m.dir === 'out');
    const ins = ms.filter((m) => m.dir === 'in');
    const nat = Number(BigInt(f.valueWei)) / 1e18;
    const paidParts = [...(nat > 0 ? [`${fmtAmt(nat)} ${nativeOf(f.chain)}`] : []), ...outs.filter((m) => m.token !== 'native').map((m) => (m.kind === 'erc20' ? `${fmtAmt(m.amount)} ${m.symbol}` : `${m.symbol} NFT`))];
    const gotParts = ins.map((m) => (m.kind === 'erc20' ? `${fmtAmt(m.amount)} ${m.symbol}` : `${m.symbol} NFT`));
    const l = appOf(f);
    const fb = bridgeOf(f);
    firstTx = {
      chain: f.chain,
      hash: f.hash,
      ts: f.ts,
      action: describe(f),
      // "via" names an app or bridge; a plain send or a token transfer has none (the token is already in "paid").
      via: l && l.kind !== 'Token' ? (fb && fb !== l.name ? `${l.name} (${fb})` : l.name) : fb ?? (f.selector && f.to && !l ? short(f.to) : null),
      paid: paidParts.length ? paidParts.slice(0, 2).join(' + ') : null,
      got: gotParts.length ? gotParts.slice(0, 2).join(' + ') : null,
      feeUsd: weiToUsd(f.feeWei, f.chain, f.ts),
      explorerUrl: chainByKey(f.chain).explorer + f.hash
    };
  }

  // ---- 02 volume ----
  const total = chains.reduce((s, c) => s + c.signedCount, 0);
  const endTs = Math.min(period.to, Math.floor(Date.now() / 1000));
  const daysElapsed = Math.max(1, (endTs - period.from) / 86400);
  const perDayMap = new Map<string, number>();
  for (const t of txs) perDayMap.set(dayKey(t.ts), (perDayMap.get(dayKey(t.ts)) ?? 0) + 1);
  const busiest = [...perDayMap.entries()].sort((a, b) => b[1] - a[1])[0];
  const byChain = chains.map((d) => ({ chain: d.chain, label: chainByKey(d.chain).label, count: d.signedCount }))
    .filter((c) => c.count > 0)
    .sort((a, b) => b.count - a.count);

  // ---- 03 gas ----
  const feeUsd = txs.map((t) => ({ t, usd: weiToUsd(t.feeWei, t.chain, t.ts) }));
  const gasBy = chains.map((d) => {
    const rows = feeUsd.filter((x) => x.t.chain === d.chain);
    return { chain: d.chain, label: chainByKey(d.chain).label, usd: rows.reduce((s, x) => s + x.usd, 0), txs: rows.length };
  })
    .filter((g) => g.txs > 0)
    .sort((a, b) => b.usd - a.usd);
  const paid = feeUsd.filter((x) => x.usd > 0).sort((a, b) => b.usd - a.usd);
  const asGas = (x?: { t: Tx; usd: number }) => (x ? { usd: x.usd, chain: x.t.chain, date: fmtDate(x.t.ts), hash: x.t.hash } : null);

  // ---- 04 dapps / 05 bridges ----
  const appCounts = new Map<string, { name: string; kind: string; count: number; chains: Set<ChainKey>; by: Map<string, number> }>();
  let unnamedTxs = 0;
  for (const t of txs) {
    const l = appOf(t);
    if (!t.to || !t.selector) continue; // plain sends are not dapp use
    // Bridge protocols have their own list; an app that sent a bridge (e.g. Jumper) still counts as an app.
    if (l && (['Token', 'Infra', 'Wallet'].includes(l.kind) || (l.kind === 'Bridge' && l.source !== 'LI.FI event' && !BRIDGE_FRONTENDS.has(l.name)))) continue;
    if (!l) {
      unnamedTxs++;
      continue;
    }
    const e = appCounts.get(l.name) ?? { name: l.name, kind: l.kind, count: 0, chains: new Set<ChainKey>(), by: new Map<string, number>() };
    e.count++;
    e.chains.add(t.chain);
    e.by.set(`${t.chain}:${t.to}`, (e.by.get(`${t.chain}:${t.to}`) ?? 0) + 1);
    appCounts.set(l.name, e);
  }
  const rankedApps = [...appCounts.values()].sort((a, b) => b.count - a.count);
  // Each app's most-called contract, so a "wrong name" report says exactly which contract to check.
  const topContract = (by: Map<string, number>) => {
    const [k] = [...by.entries()].sort((x, y) => y[1] - x[1])[0] ?? [];
    if (!k) return undefined;
    const [chain, addr] = k.split(':') as [ChainKey, string];
    return { chain, addr };
  };
  const dapps = rankedApps.slice(0, 5).map((a) => ({ name: a.name, kind: a.kind, count: a.count, chains: [...a.chains], contract: topContract(a.by) }));
  const rest = rankedApps.slice(5);

  // Only the real contracts count: spam tokens reuse "USDT" / "WETH" symbols (see knownTokenPrices).
  const symOf = (m: TokenMove) => m.symbol.toUpperCase();
  const verified = await knownTokenPrices(moves.filter((m) => m.kind === 'erc20' && m.token !== 'native' && (STABLES.has(symOf(m)) || symOf(m) === 'WETH' || symOf(m) === 'ETH'))).catch(() => new Map<string, number>());
  const priceOf = (m: TokenMove) => verified.get(`${m.chain}:${m.token.toLowerCase()}`) ?? 0;
  const isStable = (m: TokenMove) => STABLES.has(symOf(m)) && (m.chain === 'solana' || (priceOf(m) > 0.9 && priceOf(m) < 1.1));
  const isWeth = (m: TokenMove) => (symOf(m) === 'WETH' || symOf(m) === 'ETH') && m.chain !== 'solana' && priceOf(m) > 100;

  const valueUsdOfTx = (t: Tx) => {
    let usd = weiToUsd(t.valueWei, t.chain, t.ts);
    for (const m of movesByHash.get(`${t.chain}:${t.hash}`) ?? []) {
      if (m.dir !== 'out' || m.kind !== 'erc20' || m.token === 'native') continue;
      if (isStable(m)) usd += m.amount;
      else if (isWeth(m)) usd += m.amount * prices.eth(t.ts);
    }
    return usd;
  };
  const bridgeTxs = txs.filter((t) => t.ok && bridgeOf(t));
  // Bridges often carry other tokens (OP, ARB...): price those at the time of the trip, where DefiLlama is confident.
  const otherOut = (t: Tx) => (movesByHash.get(`${t.chain}:${t.hash}`) ?? []).filter((m) => m.dir === 'out' && m.kind === 'erc20' && m.token !== 'native' && !isStable(m) && !isWeth(m));
  const tripPrices = late() ? new Map<string, number>() : await tokenPricesAt(bridgeTxs.slice(0, 400).flatMap((t) => otherOut(t).map((m) => ({ chain: m.chain, token: m.token, ts: t.ts })))).catch(() => new Map<string, number>());
  const bridgeValue = (t: Tx) => valueUsdOfTx(t) + otherOut(t).reduce((s, m) => s + m.amount * (tripPrices.get(`${m.chain}:${m.token.toLowerCase()}:${t.ts}`) ?? 0), 0);
  const bridgeMap = new Map<string, { name: string; trips: number; usd: number }>();
  for (const t of bridgeTxs) {
    const name = bridgeOf(t)!;
    const e = bridgeMap.get(name) ?? { name, trips: 0, usd: 0 };
    e.trips++;
    e.usd += bridgeValue(t);
    bridgeMap.set(name, e);
  }
  const bridges = [...bridgeMap.values()].sort((a, b) => b.trips - a.trips || b.usd - a.usd).slice(0, 20);

  // Destination guess: the same asset arriving on another chain within 30 minutes, in about the amount that left
  // (85% to 102%, for fees). Matching on asset and amount keeps airdrop spam from posing as the destination.
  const incoming = moves.filter((m) => m.dir === 'in' && m.kind === 'erc20').sort((a, b) => a.ts - b.ts);
  const assetOf = (sym: string) => sym.toUpperCase().replace(/^WETH$/, 'ETH').replace(/\.E$/, '').replace(/^USDBC$/, 'USDC').replace(/^(USDT0|USD₮0)$/, 'USDT');
  const sentOf = (t: Tx) => {
    const out = (movesByHash.get(`${t.chain}:${t.hash}`) ?? []).filter((m) => m.dir === 'out' && m.kind === 'erc20').map((m) => ({ asset: assetOf(m.symbol), amount: m.amount }));
    const nat = Number(BigInt(t.valueWei)) / 1e18;
    if (nat > 0) out.push({ asset: assetOf(nativeOf(t.chain)), amount: nat });
    return out;
  };
  const routes = new Map<string, number>();
  for (const t of bridgeTxs) {
    const sent = sentOf(t);
    const dest = incoming.find(
      (m) => m.chain !== t.chain && m.ts >= t.ts && m.ts <= t.ts + 1800 && sent.some((o) => o.asset === assetOf(m.symbol) && m.amount >= o.amount * 0.85 && m.amount <= o.amount * 1.02)
    );
    if (!dest) continue;
    const k = `${chainByKey(t.chain).label}→${chainByKey(dest.chain).label}`;
    routes.set(k, (routes.get(k) ?? 0) + 1);
  }
  const fav = [...routes.entries()].sort((a, b) => b[1] - a[1])[0];

  // ---- 06 rhythm ----
  const monthCounts = new Array(12).fill(0);
  const wd = new Array(7).fill(0);
  const hr = new Array(24).fill(0);
  // Chains itemized only in part carry exact per-month counts from the nonce; the rest count their txs.
  const exactMonths = new Set<string>();
  for (const c of chains) {
    if (!c.monthly) continue;
    exactMonths.add(c.chain);
    c.monthly.forEach((v, i) => (monthCounts[i] += v));
  }
  for (const t of txs) {
    const d = new Date(t.ts * 1000);
    if (!exactMonths.has(t.chain)) monthCounts[d.getUTCMonth()]++;
    wd[d.getUTCDay()]++;
    hr[d.getUTCHours()]++;
  }
  const loudest = monthCounts.reduce((bi, v, i, arr) => (v > arr[bi] ? i : bi), 0);
  const night = hr.slice(0, 5).reduce((s, v) => s + v, 0);

  // ---- 07 biggests ----
  let big: ReceiptData['biggests']['biggestMove'] = null;
  for (const t of txs) {
    if (!t.ok) continue;
    const nat = Number(BigInt(t.valueWei)) / 1e18;
    const candidates: { usd: number; label: string }[] = [];
    if (nat > 0) candidates.push({ usd: nat * prices.usd(t.chain, t.ts), label: `${fmtAmt(nat)} ${nativeOf(t.chain)}` });
    for (const m of movesByHash.get(`${t.chain}:${t.hash}`) ?? []) {
      if (m.dir === 'out' && m.kind === 'erc20' && isStable(m)) candidates.push({ usd: m.amount, label: `${fmtAmt(m.amount)} ${m.symbol}` });
    }
    for (const c of candidates) {
      if (!big || c.usd > big.usd) {
        const l = appOf(t);
        const b = bridgeOf(t);
        const via = l && l.kind !== 'Token' ? (b && b !== l.name ? `${l.name} (${b})` : l.name) : b;
        const verb = describe(t);
        big = { usd: c.usd, label: c.label, detail: `${verb}${via ? ` via ${via}` : ''} on ${chainByKey(t.chain).label}`, date: fmtDate(t.ts), hash: t.hash, chain: t.chain };
      }
    }
  }
  // Only count tokens and mints from txs the wallet signed: airdropped spam doesn't count.
  const own = moves.filter((m) => signed.has(`${m.chain}:${m.hash}`));
  const tokensTouched = new Set(own.filter((m) => m.kind === 'erc20' && m.token !== 'native').map((m) => `${m.chain}:${m.token}`)).size;
  // Count mints, not copies: an ERC-1155 mint can carry an enormous quantity (one wallet showed 494,784,361).
  const nftsMinted = own.filter((m) => m.mint && m.dir === 'in' && m.kind !== 'erc20').length;
  const contractsDeployed = txs.filter((t) => t.created).length;
  const days = [...perDayMap.keys()].sort();
  let streak = 0, best = 0, prev = '';
  for (const d of days) {
    const cont = prev && (Date.parse(d) - Date.parse(prev)) / 86400000 === 1;
    streak = cont ? streak + 1 : 1;
    best = Math.max(best, streak);
    prev = d;
  }

  // ---- 08 type ----
  const chainsActive = byChain.length;
  const dexTxs = txs.filter((t) => appOf(t)?.kind === 'DEX' && !bridgeOf(t)).length;
  const lendTxs = txs.filter((t) => appOf(t)?.kind === 'Lending').length;
  const detailed = txs.length || 1;
  const perActiveDay = txs.length / Math.max(1, days.length);
  const trips = bridgeTxs.length;
  const nightShare = night / detailed;
  let type: ReceiptData['type'];
  if (total === 0)
    type = { name: 'BLANK PAPER', blurb: 'Nothing signed in 2026 yet. The printer is warm whenever you are.', facts: [{ label: 'TXS SIGNED', value: '0' }] };
  else
  // Bridging has to be a real share of the year, not just 15 crossings: active traders cross that often anyway.
  // A wallet that minted far more than it bridged reads as a collector first.
  if (trips >= 15 && chainsActive >= 3 && trips / Math.max(1, total) >= 0.08 && !(nftsMinted >= 100 && nftsMinted >= 2 * trips))
    type = { name: 'BRIDGE HOPPER', blurb: 'Liquidity follows you. You never stayed on one chain long enough to get comfortable.', facts: [{ label: 'CROSSINGS', value: String(trips) }, { label: 'CHAINS ACTIVE', value: `${chainsActive}` }, { label: 'TOP BRIDGE', value: bridges[0]?.name ?? '-' }] };
  else if (contractsDeployed >= 3)
    type = { name: 'BUILDER', blurb: 'You shipped. Other people interact with your contracts now.', facts: [{ label: 'CONTRACTS DEPLOYED', value: String(contractsDeployed) }, { label: 'CHAINS ACTIVE', value: `${chainsActive}` }, { label: 'TXS SIGNED', value: total.toLocaleString('en-US') }] };
  else if (nftsMinted >= 25)
    type = { name: 'COLLECTOR', blurb: 'If it was mintable, you minted it. Your wallet is a gallery.', facts: [{ label: 'NFTS MINTED', value: String(nftsMinted) }, { label: 'TOKENS TOUCHED', value: String(tokensTouched) }, { label: 'ACTIVE DAYS', value: String(days.length) }] };
  else if (lendTxs >= 20 && lendTxs / detailed >= 0.2)
    type = { name: 'BANKER', blurb: 'Supply, borrow, repay, repeat. You ran your own balance sheet onchain.', facts: [{ label: 'LENDING MOVES', value: String(lendTxs) }, { label: 'TOP PROTOCOL', value: rankedApps.find((a) => a.kind === 'Lending')?.name ?? '-' }, { label: 'TXS SIGNED', value: total.toLocaleString('en-US') }] };
  else if (nightShare >= 0.4)
    type = { name: 'NIGHT OWL', blurb: 'The chain never sleeps and neither do you. Most of your moves land after midnight UTC.', facts: [{ label: 'NIGHT SHARE', value: `${Math.round(nightShare * 100)}%` }, { label: 'BUSIEST HOUR', value: `${String(hr.indexOf(Math.max(...hr))).padStart(2, '0')}:00 UTC` }, { label: 'TXS SIGNED', value: total.toLocaleString('en-US') }] };
  else if (dexTxs / detailed >= 0.4)
    type = { name: 'DEGEN', blurb: 'Swap, swap, swap. You treated the DEX like a group chat.', facts: [{ label: 'SWAPS', value: String(dexTxs) }, { label: 'TOP DAPP', value: dapps[0]?.name ?? '-' }, { label: 'TOKENS TOUCHED', value: String(tokensTouched) }] };
  else if (perActiveDay >= 6)
    type = { name: 'FARMER', blurb: 'Many small moves, every day, like clockwork. Someone is chasing points.', facts: [{ label: 'TXS PER ACTIVE DAY', value: perActiveDay.toFixed(1) }, { label: 'LONGEST STREAK', value: `${best} days` }, { label: 'TXS SIGNED', value: total.toLocaleString('en-US') }] };
  else if (total < 40)
    type = { name: 'HOLDER', blurb: 'Few moves, all deliberate. You let your bags do the work.', facts: [{ label: 'TXS SIGNED', value: String(total) }, { label: 'ACTIVE DAYS', value: String(days.length) }, { label: 'CHAINS ACTIVE', value: `${chainsActive}` }] };
  else
    type = { name: 'TOURIST', blurb: 'A bit of everything, everywhere. You came to look around and stayed.', facts: [{ label: 'CHAINS ACTIVE', value: `${chainsActive}` }, { label: 'DAPPS USED', value: String(rankedApps.length) }, { label: 'ACTIVE DAYS', value: String(days.length) }] };

  return {
    version: 1,
    address,
    name,
    period,
    generatedAt: Math.floor(Date.now() / 1000),
    coverage: [
      ...chains.filter((d) => d.signedCount > 0).map((d) => ({ chain: d.chain, signed: d.signedCount, detailed: d.txs.length, source: d.source, partial: d.partial })),
      ...failed.map((k) => ({ chain: k, signed: 0, detailed: 0, source: '-', partial: false, failed: true }))
    ],
    firstTx,
    volume: { total, perDay: total / daysElapsed, byChain, busiestDay: busiest ? { date: fmtDate(Date.parse(busiest[0]) / 1000), count: busiest[1] } : null },
    gas: { totalUsd: gasBy.reduce((s, g) => s + g.usd, 0), byChain: gasBy, priciest: asGas(paid[0]), cheapest: asGas(paid[paid.length - 1]) },
    dapps,
    otherDapps: { count: rest.length, txs: rest.reduce((s, a) => s + a.count, 0) + unnamedTxs },
    bridges,
    bridgeTotals: { trips, usd: bridgeTxs.reduce((s, t) => s + bridgeValue(t), 0) },
    favRoute: fav ? { from: fav[0].split('→')[0], to: fav[0].split('→')[1], count: fav[1] } : null,
    rhythm: {
      months: monthCounts.map((count, i) => ({ label: MON[i], count })),
      loudestMonth: total === 0 ? { label: '-', count: 0 } : { label: ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'][loudest], count: monthCounts[loudest] },
      busiestWeekday: DAYS[wd.indexOf(Math.max(...wd))],
      busiestHour: hr.indexOf(Math.max(...hr)),
      nightShare
    },
    biggests: { biggestMove: big, tokensTouched, nftsMinted, contractsDeployed, longestStreak: best, activeDays: days.length },
    type,
    hyperliquid,
    chainsActive,
    chainsScanned
  };
}
