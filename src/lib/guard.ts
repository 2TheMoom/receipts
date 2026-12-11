import { kvIncr } from './kv.ts';

/**
 * Spend protection for the public site. Only NEW scans count (cached receipts are free):
 * - per visitor IP: SCANS_PER_IP_HOUR new scans per hour
 * - site-wide: SCANS_PER_HOUR new scans per hour (a hard ceiling on RPC spend)
 * - per instance: at most MAX_CONCURRENT scans running at once
 * Counters live in Upstash when configured (shared across instances), else in memory (per instance).
 */
const SCANS_PER_IP_HOUR = Number(process.env.SCANS_PER_IP_HOUR ?? 6);
const SCANS_PER_HOUR = Number(process.env.SCANS_PER_HOUR ?? 200);
const MAX_CONCURRENT = Number(process.env.MAX_CONCURRENT_SCANS ?? 3);
let running = 0;

export function clientIp(req: Request): string {
  const fwd = req.headers.get('x-forwarded-for');
  return (fwd?.split(',')[0] ?? req.headers.get('x-real-ip') ?? 'unknown').trim();
}

/** fresh=1 (skip cache) is for the owner only: requires ?token= matching ADMIN_TOKEN. */
export function allowFresh(req: Request): boolean {
  const url = new URL(req.url);
  if (url.searchParams.get('fresh') !== '1') return false;
  const admin = process.env.ADMIN_TOKEN?.trim();
  if (!admin) return process.env.NODE_ENV !== 'production'; // local dev: allowed
  return url.searchParams.get('token') === admin;
}

export class LimitError extends Error {}

/** Call right before starting a new (uncached) scan. Returns a release function. */
export async function admitScan(ip: string): Promise<() => void> {
  const hour = Math.floor(Date.now() / 3_600_000);
  const [perIp, global] = await Promise.all([kvIncr(`rl:ip:${ip}:${hour}`, 3700), kvIncr(`rl:all:${hour}`, 3700)]);
  if (perIp > SCANS_PER_IP_HOUR) throw new LimitError('You have printed a lot of new receipts this hour. Try again in a bit; receipts already printed still open instantly.');
  if (global > SCANS_PER_HOUR) throw new LimitError('The printer is busy right now. Try again in a few minutes.');
  if (running >= MAX_CONCURRENT) throw new LimitError('The printer is busy right now. Try again in a minute.');
  running++;
  let released = false;
  return () => {
    if (!released) running--;
    released = true;
  };
}
