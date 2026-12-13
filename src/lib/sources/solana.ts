import { Connection } from '@solana/web3.js';
import { fetchJson, throttled, mapLimit } from '../http.ts';
import type { ChainData, Tx, TokenMove } from '../types.ts';
import type { TxEvent } from '../events.ts';

export const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function rpcUrl() {
  const key = process.env.ALCHEMY_API_KEY?.trim();
  if (!key) throw new Error('ALCHEMY_API_KEY is not set');
  return `https://solana-mainnet.g.alchemy.com/v2/${key}`;
}
const rpc = (body: unknown) =>
  throttled('alchemy:solana', 40, () => fetchJson(rpcUrl(), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, { retries: 4 }));

/** Programs that are plumbing, not apps: skipped when deciding which app a tx used. */
const INFRA = new Set([
  '11111111111111111111111111111111',
  'ComputeBudget111111111111111111111111111111',
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
  'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo',
  'AddressLookupTab1e1111111111111111111111111',
  'KeccakSecp256k11111111111111111111111111111',
  'Ed25519SigVerify111111111111111111111111111'
]);

/** Mayan's program (seen inside Mayan-routed txs; also Mayan's address in its own explorer API). */
const MAYAN_PREFIX = 'Gx9rivpS3YR8pBFwMuP6omYqVxunpLvLkNn7ubNyuZZ5';
/** Relay's Solana deposit program, called alongside DepositNative / DepositToken (prefix as observed). */
const RELAY_PREFIX = '99vQwtBw';

/** Bridge protocols recognized when an unknown program calls them internally (program-id prefixes). */
const SOL_BRIDGE_INNER: [string, string][] = [
  ['CCTPV2', 'Circle CCTP'],
  ['CCTPiPYPc6AsJuwueEnWgSgucamXDZwBd53dQ11YiKX3', 'Circle CCTP'],
  ['CCTPmbSD7gX1bxKPAmg77w8oFzNFpaQiQUWD43TKaecd', 'Circle CCTP'],
  ['worm2ZoG2kUd4vFXhvjh93UUH596ayRfgQ2MgjNMTth', 'Wormhole'],
  ['wormDTUJ6AWPNvk59vGQbDvGJmqbDTdgWgAqcLBCgUb', 'Wormhole'],
  ['src5qyZHqTqecJV4aY6Cb6zDZLMDzrDKKezs22MPHr4', 'deBridge']
];

const MINTS: Record<string, string> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
  So11111111111111111111111111111111111111112: 'WSOL',
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: 'JUP',
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: 'mSOL',
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: 'JitoSOL',
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: 'BONK'
};

/** Resolves name.sol on-chain with Bonfida's SNS library (respects the name's SOL record, else its owner). */
async function resolveSns(name: string): Promise<string> {
  const { resolve } = await import('@bonfida/spl-name-service');
  try {
    const owner = await resolve(new Connection(rpcUrl(), 'confirmed'), name.replace(/\.sol$/i, '').toLowerCase());
    return owner.toBase58();
  } catch {
    throw new Error(`${name} is not a registered .sol name.`);
  }
}
export const resolveSolana = (q: string) => (SOLANA_ADDRESS.test(q) ? Promise.resolve(q) : resolveSns(q));

export async function fetchSolana(address: string, start: number, end: number, onNote?: (n: string) => void, stopAt = Infinity): Promise<ChainData> {
  const late = () => Date.now() > stopAt;
  // 1) every signature touching the address in the period (newest first, 1,000 per page)
  const sigs: { signature: string; blockTime: number; err: unknown }[] = [];
  let before: string | undefined;
  // Cost cap: list at most 20k signatures.
  for (let guard = 0; guard < 20; guard++) {
    const r: any = await rpc({ jsonrpc: '2.0', id: 1, method: 'getSignaturesForAddress', params: [address, { limit: 1000, ...(before ? { before } : {}) }] });
    const page: any[] = r.result ?? [];
    if (!page.length) break;
    for (const s of page) if (s.blockTime >= start && s.blockTime < end) sigs.push(s);
    before = page[page.length - 1].signature;
    if (page[page.length - 1].blockTime < start || page.length < 1000) break;
    onNote?.(`${sigs.length} signatures`);
    if (late()) break;
  }
  const CAP = 6000;
  const toRead = sigs.slice(0, CAP);
  if (sigs.length > 300) onNote?.(`reading ${toRead.length} txs`);

  // 2) read each tx: keep those the wallet signed; derive app (program), SOL and token movements
  const txs: Tx[] = [];
  const moves: TokenMove[] = [];
  const chunks: (typeof toRead)[] = [];
  for (let i = 0; i < toRead.length; i += 40) chunks.push(toRead.slice(i, i + 40));
  let done = 0;
  let read = 0;
  await mapLimit(chunks, 4, async (chunk) => {
    if (late()) return; // out of time: the count is scaled from what was read
    read += chunk.length;
    const res: any = await rpc(
      chunk.map((s, j) => ({ jsonrpc: '2.0', id: j, method: 'getTransaction', params: [s.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }] }))
    );
    for (const r of Array.isArray(res) ? res : []) {
      const t = r.result;
      if (!t) continue;
      const sig = chunk[r.id].signature;
      const keys: { pubkey: string; signer: boolean }[] = t.transaction.message.accountKeys.map((k: any) => (typeof k === 'string' ? { pubkey: k, signer: false } : k));
      const idx = keys.findIndex((k) => k.pubkey === address);
      const signed = idx >= 0 && keys[idx].signer;
      const ts = t.blockTime;
      // token movements for the wallet (signed or not, like EVM transfers)
      const pre = new Map<string, number>();
      for (const b of t.meta?.preTokenBalances ?? []) if (b.owner === address) pre.set(b.mint, (pre.get(b.mint) ?? 0) + Number(b.uiTokenAmount?.uiAmount ?? 0));
      const post = new Map<string, number>();
      for (const b of t.meta?.postTokenBalances ?? []) if (b.owner === address) post.set(b.mint, (post.get(b.mint) ?? 0) + Number(b.uiTokenAmount?.uiAmount ?? 0));
      for (const mint of new Set([...pre.keys(), ...post.keys()])) {
        const delta = (post.get(mint) ?? 0) - (pre.get(mint) ?? 0);
        if (Math.abs(delta) < 1e-12) continue;
        moves.push({ chain: 'solana', hash: sig, ts, token: mint, symbol: MINTS[mint] ?? `${mint.slice(0, 4)}…`, kind: 'erc20', amount: Math.abs(delta), dir: delta > 0 ? 'in' : 'out', counterparty: '', mint: false });
      }
      if (!signed) continue;
      const fee = Number(t.meta?.fee ?? 0);
      const solDelta = idx >= 0 ? Number(t.meta.postBalances[idx]) - Number(t.meta.preBalances[idx]) + fee : 0;
      if (solDelta > 0) moves.push({ chain: 'solana', hash: sig, ts, token: 'native', symbol: 'SOL', kind: 'erc20', amount: solDelta / 1e9, dir: 'in', counterparty: '', mint: false });
      const programs: string[] = (t.transaction.message.instructions ?? []).map((ix: any) => ix.programId).filter(Boolean);
      const app = programs.find((p) => !INFRA.has(p)) ?? null;
      // What the tx did, for programs without a public name: inner programs + logged instruction names.
      const inner = new Set<string>();
      for (const g of t.meta?.innerInstructions ?? []) for (const ix of g.instructions ?? []) if (ix.programId) inner.add(ix.programId);
      const ixNames = (t.meta?.logMessages ?? []).map((l: string) => /^Program log: Instruction: (\w+)/.exec(l)?.[1]).filter(Boolean) as string[];
      const touched = new Set([...programs, ...inner]);
      const hasProgram = (prefix: string) => [...touched].some((p) => p.startsWith(prefix));
      // Which bridge carried the funds: a bridge's own program shows up in the tx (checked in priority order).
      const bridge = hasProgram(MAYAN_PREFIX)
        ? 'Mayan'
        : hasProgram(RELAY_PREFIX) || ixNames.some((n) => /^deposit(native|token)$/i.test(n))
          ? 'Relay'
          : (SOL_BRIDGE_INNER.find(([prefix]) => hasProgram(prefix))?.[1] ?? null);
      const events: TxEvent[] = [];
      let appHint: Tx['appHint'] = undefined;
      // LI.FI's Solana program logs "LI.FI TX: 0x…". Its logs don't name the front-end, so we credit Jumper, LI.FI's own app.
      const lifi = (t.meta?.logMessages ?? []).some((l: string) => l.startsWith('Program log: LI.FI TX:'));
      if (lifi) events.push(bridge ? { kind: 'lifi-bridge', app: 'Jumper', bridge } : { kind: 'lifi-swap', app: 'Jumper' });
      else if (bridge) events.push({ kind: 'bridge', bridge });
      else if (ixNames.some((n) => /bridge/i.test(n))) events.push({ kind: 'bridge', bridge: app ? `Bridge ${app.slice(0, 4)}…` : 'Bridge' });
      if (ixNames.some((n) => /claim/i.test(n))) appHint = { name: 'Airdrop claims', kind: 'Other' };
      else if (ixNames.length && ixNames.every((n) => /withdrawexcesslamports|closeaccount|burn|getaccountdatasize|initialize/i.test(n))) appHint = { name: 'Account cleanup', kind: 'Infra' };
      txs.push({
        chain: 'solana',
        hash: sig,
        ts,
        to: app, // the app's program id (case-sensitive base58)
        valueWei: (BigInt(Math.max(0, -solDelta)) * 1_000_000_000n).toString(), // lamports scaled to 18 decimals
        feeWei: (BigInt(fee) * 1_000_000_000n).toString(),
        selector: app ? 'solana' : null,
        method: ixNames.find((n) => !/getaccountdatasize|initialize|createtokenaccount|transfer/i.test(n)) ?? null,
        ok: !t.meta?.err,
        created: null,
        events,
        appHint
      });
    }
    done += chunk.length;
    if (toRead.length > 300 && done % 400 < 40) onNote?.(`txs ${done}/${toRead.length}`);
  });
  txs.sort((a, b) => a.ts - b.ts);
  const partial = read < sigs.length;
  // Signed count: exact for what we read; beyond the cap (or the deadline), scale by the signed share we saw.
  const signedCount = partial && read ? Math.round(txs.length * (sigs.length / read)) : txs.length;
  return { chain: 'solana', signedCount, txs, moves, source: 'Alchemy (Solana)', partial };
}

/** Program name from its on-chain Anchor IDL (stored at createWithSeed(PDA([]), "anchor:idl")), cached forever. */
export async function solanaProgramName(programId: string): Promise<string | null> {
  const { kvOnce } = await import('../kv.ts');
  return kvOnce(`solidl:${programId}`, async () => {
    try {
      const { PublicKey } = await import('@solana/web3.js');
      const { inflateSync } = await import('node:zlib');
      const pid = new PublicKey(programId);
      const [base] = PublicKey.findProgramAddressSync([], pid);
      const idl = await PublicKey.createWithSeed(base, 'anchor:idl', pid);
      const r: any = await rpc({ jsonrpc: '2.0', id: 1, method: 'getAccountInfo', params: [idl.toBase58(), { encoding: 'base64' }] });
      const raw = r?.result?.value?.data?.[0];
      if (!raw) return null;
      const buf = Buffer.from(raw, 'base64');
      const json = JSON.parse(inflateSync(buf.subarray(44, 44 + buf.readUInt32LE(40))).toString());
      return (json.metadata?.name ?? json.name ?? null) as string | null;
    } catch {
      return null;
    }
  });
}
