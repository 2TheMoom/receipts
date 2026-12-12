import { fetchJson, throttled } from '../http.ts';
import type { ReceiptData } from '../types.ts';

const INFO = 'https://api.hyperliquid.xyz/info';
const post = (body: unknown) =>
  throttled('hyperliquid', 120, () => fetchJson(INFO, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, { retries: 3 }));

/**
 * HyperCore (Hyperliquid's trading layer) is not an EVM chain: trades and transfers live behind its public info API.
 * Spot markets come back as "@<index>", resolved to token names through spotMeta.
 */
export async function fetchHyperCore(address: string, start: number, end: number): Promise<ReceiptData['hyperliquid']> {
  const user = address.toLowerCase();
  const fills: any[] = [];
  let from = start * 1000;
  let capped = false;
  // Cost cap: 50 pages (100,000 fills). Past it, the count is shown as "100,000+" and volume covers those fills.
  for (let guard = 0; ; guard++) {
    if (guard === 50) { capped = true; break; }
    const page: any[] = await post({ type: 'userFillsByTime', user, startTime: from, endTime: end * 1000, aggregateByTime: false });
    if (!Array.isArray(page) || page.length === 0) break;
    fills.push(...page);
    if (page.length < 2000) break; // API returns at most 2000 per call
    from = Math.max(...page.map((f) => f.time)) + 1;
  }
  const ledger: any[] = await post({ type: 'userNonFundingLedgerUpdates', user, startTime: start * 1000, endTime: end * 1000 }).catch(() => []);
  if (!fills.length && !(Array.isArray(ledger) && ledger.length)) return null;

  let spotNames = new Map<string, string>();
  if (fills.some((f) => String(f.coin).startsWith('@'))) {
    const meta: any = await post({ type: 'spotMeta' }).catch(() => null);
    if (meta?.universe && meta?.tokens) {
      const tok = new Map<number, string>(meta.tokens.map((t: any) => [t.index, t.name]));
      spotNames = new Map(meta.universe.map((u: any) => [`@${u.index}`, `${tok.get(u.tokens[0]) ?? '?'}/${tok.get(u.tokens[1]) ?? '?'}`]));
    }
  }
  const byCoin = new Map<string, number>();
  let volume = 0, fees = 0, pnl = 0;
  for (const f of fills) {
    const v = Number(f.px) * Number(f.sz);
    volume += v;
    fees += Number(f.fee || 0);
    pnl += Number(f.closedPnl || 0);
    const name = spotNames.get(f.coin) ?? f.coin;
    byCoin.set(name, (byCoin.get(name) ?? 0) + v);
  }
  return {
    trades: fills.length,
    tradesCapped: capped,
    volumeUsd: volume,
    feesUsd: fees,
    pnlUsd: pnl,
    transfers: Array.isArray(ledger) ? ledger.length : 0,
    topCoins: [...byCoin.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([coin, volumeUsd]) => ({ coin, volumeUsd })),
    firstTs: fills.length ? Math.floor(Math.min(...fills.map((f) => f.time)) / 1000) : null
  };
}
