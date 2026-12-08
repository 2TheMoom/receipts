import type { ReceiptData } from './types.ts';
import { chainLabel } from './chains.ts';

export const CHAIN_LABEL = new Proxy({} as Record<string, string>, { get: (_t, k: string) => chainLabel(k) });
const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const WD = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const pad = (n: number) => String(n).padStart(2, '0');

export const int = (n: number) => Math.round(n).toLocaleString('en-US');
export const usd = (n: number) =>
  n >= 1000 ? `$${int(n)}` : n >= 0.01 ? `$${n.toFixed(2)}` : n > 0 ? `$${Number(n.toPrecision(2))}` : '$0';
export const dateLong = (ts: number) => {
  const d = new Date(ts * 1000);
  return `${WD[d.getUTCDay()]} ${pad(d.getUTCDate())} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};
export const dateShort = (ts: number) => {
  const d = new Date(ts * 1000);
  return `${pad(d.getUTCDate())} ${MON[d.getUTCMonth()]}`;
};
export const timeUtc = (ts: number, seconds = true) => {
  const d = new Date(ts * 1000);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}${seconds ? `:${pad(d.getUTCSeconds())}` : ''} UTC`;
};
export const intoYear = (ts: number, from: number) => {
  const s = ts - from;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} minutes into the new year.`;
  if (s < 86400 * 2) return `${Math.round(s / 3600)} hours into the new year.`;
  return `${Math.round(s / 86400)} days into the year.`;
};
export const displayName = (d: ReceiptData) => d.name ?? `${d.address.slice(0, 6)}…${d.address.slice(-4)}`;

export interface Summary { no: string; label: string; value: string; accent?: boolean }
export function summaryLines(d: ReceiptData): Summary[] {
  return [
    { no: '01', label: 'FIRST TX', value: d.firstTx ? `${dateShort(d.firstTx.ts)} ${timeUtc(d.firstTx.ts, false)}` : '-' },
    { no: '02', label: 'TXS SIGNED', value: int(d.volume.total) },
    { no: '03', label: 'GAS PAID', value: usd(d.gas.totalUsd) },
    { no: '04', label: 'TOP DAPP', value: d.dapps[0]?.name ?? '-' },
    { no: '05', label: 'TOP BRIDGE', value: d.bridges[0]?.name ?? 'none' },
    { no: '06', label: 'LOUDEST', value: d.rhythm.loudestMonth.label },
    { no: '07', label: 'BIGGEST', value: d.biggests.biggestMove?.label ?? '-' },
    { no: '08', label: 'TYPE', value: d.type.name, accent: true }
  ];
}

export function coverageNote(d: ReceiptData): string | null {
  const counted = d.coverage.reduce((n, c) => n + c.signed, 0);
  const itemized = d.coverage.reduce((n, c) => n + c.detailed, 0);
  const countOnly = d.coverage.filter((c) => !c.failed && c.signed > 0 && c.detailed === 0).map((c) => CHAIN_LABEL[c.chain]);
  const failed = d.coverage.filter((c) => c.failed).map((c) => CHAIN_LABEL[c.chain]);
  const parts: string[] = [];
  if (itemized < counted) parts.push(`${int(itemized)} of ${int(counted)} txs itemized`);
  if (countOnly.length) parts.push(`count only: ${countOnly.join(", ")}`);
  if (failed.length) parts.push(`couldn't read: ${failed.join(", ")}`);
  return parts.length ? parts.join(" · ") : null;
}
