import { fetchJson, throttled } from '../http.ts';

/**
 * Coinbase Developer Platform SQL API (free Client API key from portal.cdp.coinbase.com).
 * base.transactions lists every tx by sender, including approvals and calls that moved no tokens,
 * which Alchemy's transfer index can't see. We only take hashes + timestamps here; details come from receipts.
 * Limits (docs): 2 queries/s, 50k rows, 30s per query, so we query one month at a time.
 */
const URL_ = 'https://api.cdp.coinbase.com/platform/v2/data/query/run';

export const cdpEnabled = () => !!process.env.CDP_CLIENT_KEY?.trim();

async function query(sql: string): Promise<any[]> {
  const key = process.env.CDP_CLIENT_KEY!.trim();
  const r: any = await throttled('cdp', 550, () =>
    fetchJson(URL_, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ sql }) }, { retries: 3, timeoutMs: 45000 })
  );
  if (!Array.isArray(r?.result)) throw new Error(`CDP SQL: ${JSON.stringify(r).slice(0, 200)}`);
  return r.result;
}

const sqlTime = (ts: number) => new Date(ts * 1000).toISOString().slice(0, 19).replace('T', ' ');

export async function baseSentTxs(address: string, start: number, end: number): Promise<{ hash: string; ts: number; block: number }[]> {
  const me = address.toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(me)) throw new Error('bad address');
  const months: [number, number][] = [];
  for (let m = 0; m < 12; m++) {
    const a = Date.UTC(new Date(start * 1000).getUTCFullYear(), m, 1) / 1000;
    const b = Date.UTC(new Date(start * 1000).getUTCFullYear(), m + 1, 1) / 1000;
    if (a < end && a <= Date.now() / 1000) months.push([Math.max(a, start), Math.min(b, end)]);
  }
  const out: { hash: string; ts: number; block: number }[] = [];
  for (const [a, b] of months) {
    const rows = await query(
      `SELECT transaction_hash, timestamp, block_number FROM base.transactions WHERE from_address = '${me}' AND timestamp >= toDateTime('${sqlTime(a)}') AND timestamp < toDateTime('${sqlTime(b)}') ORDER BY block_number LIMIT 50000`
    );
    for (const r of rows) out.push({ hash: String(r.transaction_hash).toLowerCase(), ts: Math.floor(Date.parse(String(r.timestamp).replace(' ', 'T') + 'Z') / 1000), block: Number(r.block_number) });
  }
  return out;
}
