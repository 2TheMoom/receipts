import { createPrivateKey, randomBytes, sign } from 'node:crypto';
import { fetchJson, throttled } from '../http.ts';

/**
 * Coinbase Developer Platform SQL API.
 * base.transactions lists every tx by sender, including approvals and calls that moved no tokens,
 * which Alchemy's transfer index can't see. We only take hashes + timestamps here; details come from receipts.
 * Limits (docs): 2 queries/s, 50k rows, 30s per query, so we query one month at a time.
 * Auth: a secret API key (Ed25519, all permissions None) signs a 2-minute JWT per request; else the client key.
 */
const HOST = 'api.cdp.coinbase.com';
const PATH = '/platform/v2/data/query/run';
const URL_ = `https://${HOST}${PATH}`;

const secretKey = () => (process.env.CDP_API_KEY_ID?.trim() && process.env.CDP_API_KEY_SECRET?.trim() ? { id: process.env.CDP_API_KEY_ID.trim(), secret: process.env.CDP_API_KEY_SECRET.trim() } : null);
export const cdpEnabled = () => !!secretKey() || !!process.env.CDP_CLIENT_KEY?.trim();

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');

/** CDP JWT: EdDSA over {header, payload} with the key's 32-byte seed; scoped to one method + URL, valid 120s. */
function cdpJwt(id: string, secret: string, method: string): string {
  const raw = Buffer.from(secret, 'base64'); // 64 bytes: 32-byte seed + 32-byte public key
  const key = createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', d: b64url(raw.subarray(0, 32)), x: b64url(raw.subarray(32, 64)) }, format: 'jwk' });
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'EdDSA', kid: id, typ: 'JWT', nonce: randomBytes(16).toString('hex') };
  const payload = { sub: id, iss: 'cdp', aud: ['cdp_service'], nbf: now, exp: now + 120, uris: [`${method} ${HOST}${PATH}`] };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  return `${signingInput}.${b64url(sign(null, Buffer.from(signingInput), key))}`;
}

async function query(sql: string): Promise<any[]> {
  const sk = secretKey();
  const bearer = () => (sk ? cdpJwt(sk.id, sk.secret, 'POST') : process.env.CDP_CLIENT_KEY!.trim());
  const r: any = await throttled('cdp', 550, () =>
    fetchJson(URL_, { method: 'POST', headers: { authorization: `Bearer ${bearer()}`, 'content-type': 'application/json' }, body: JSON.stringify({ sql }) }, { retries: 3, timeoutMs: 45000 })
  );
  // A query with no matches answers {"metadata":{"rowCount":0},"result":null}, not an empty array.
  if (r?.result == null && r?.metadata?.rowCount === 0) return [];
  if (!Array.isArray(r?.result)) throw new Error(`CDP SQL: ${JSON.stringify(r).slice(0, 200)}`);
  return r.result;
}

/** Accepts "2026-01-01 00:16:03", ISO strings with a zone ("…T…Z"), or epoch seconds/ms. */
function parseTs(v: unknown): number {
  if (typeof v === 'number') return v > 1e12 ? Math.floor(v / 1000) : v;
  const s = String(v).trim();
  if (/^\d+$/.test(s)) return parseTs(Number(s));
  const iso = /[zZ]$|[+-]\d\d:?\d\d$/.test(s) ? s.replace(' ', 'T') : s.replace(' ', 'T') + 'Z';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) throw new Error(`CDP SQL: unreadable timestamp ${JSON.stringify(v).slice(0, 40)}`);
  return Math.floor(ms / 1000);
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
    for (const r of rows) out.push({ hash: String(r.transaction_hash).toLowerCase(), ts: parseTs(r.timestamp), block: Number(r.block_number) });
  }
  return out;
}
