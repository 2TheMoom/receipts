import { kvAddFloat, kvGetMany, kvIncr } from './kv.ts';

/**
 * Spend protection for the public site. Only NEW scans count (cached receipts are free):
 * - per visitor IP: SCANS_PER_IP_HOUR new scans per hour
 * - site-wide: SCANS_PER_HOUR new scans per hour (a hard ceiling on RPC spend)
 * - per instance: at most MAX_CONCURRENT scans running at once
 * Counters live in Upstash when configured (shared across instances), else in memory (per instance).
 */
const SCANS_PER_IP_HOUR = Number(process.env.SCANS_PER_IP_HOUR ?? 6);
const SCANS_PER_HOUR = Number(process.env.SCANS_PER_HOUR ?? 200);
const MAX_CONCURRENT = Number(process.env.MAX_CONCURRENT_SCANS ?? 5);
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

/**
 * CPU budget. The site runs on Vercel Hobby: 4 active-CPU hours per rolling 30 days for the whole team, and going
 * over pauses every project (503) until someone intervenes. Scans spend almost all of it, so they get a budget:
 * at most SCAN_CPU_BUDGET_SECONDS over the last 30 days (default 2.5 h, leaving 1.5 h for pages, share cards and
 * the team's other projects) and SCAN_CPU_DAY_SECONDS in one UTC day (default 50 min, so a launch spike can't
 * spend the month). Usage is recorded per day in Upstash after each scan.
 */
const CPU_BUDGET_S = Number(process.env.SCAN_CPU_BUDGET_SECONDS ?? 9000);
const CPU_DAY_S = Number(process.env.SCAN_CPU_DAY_SECONDS ?? 3000);
const dayKey = (t: number) => `cpu:${new Date(t).toISOString().slice(0, 10)}`;
// Charge the instance's CPU since the last charge, so overlapping scans on one instance are counted once.
let lastCpu = process.cpuUsage();
function chargeCpu(): void {
  const d = process.cpuUsage(lastCpu);
  lastCpu = process.cpuUsage();
  kvAddFloat(dayKey(Date.now()), (d.user + d.system) / 1e6, 31 * 86400).catch(() => {});
}

async function cpuBudgetLeft(): Promise<{ day: number; month: number }> {
  const now = Date.now();
  const keys = Array.from({ length: 30 }, (_, i) => dayKey(now - i * 86_400_000));
  const vals = await kvGetMany<number>(keys).catch(() => [] as (number | null)[]);
  const used = vals.map((v) => Number(v) || 0);
  return { day: CPU_DAY_S - (used[0] ?? 0), month: CPU_BUDGET_S - used.reduce((s, v) => s + v, 0) };
}

/** Call right before starting a new (uncached) scan. Returns a release function. */
export async function admitScan(ip: string): Promise<() => void> {
  const left = await cpuBudgetLeft();
  if (left.day <= 0 || left.month <= 0)
    throw new LimitError("Today's paper roll is used up. Receipts already printed still open; new ones print again tomorrow (UTC).");
  // Checked first: a refusal here must not use up the visitor's or the site's hourly scans.
  if (running >= MAX_CONCURRENT) throw new LimitError('The printer is busy right now. Try again in a minute.');
  const hour = Math.floor(Date.now() / 3_600_000);
  const [perIp, global] = await Promise.all([kvIncr(`rl:ip:${ip}:${hour}`, 3700), kvIncr(`rl:all:${hour}`, 3700)]);
  if (perIp > SCANS_PER_IP_HOUR) throw new LimitError('You have printed a lot of new receipts this hour. Try again in a bit; receipts already printed still open instantly.');
  if (global > SCANS_PER_HOUR) throw new LimitError('The printer is busy right now. Try again in a few minutes.');
  if (running >= MAX_CONCURRENT) throw new LimitError('The printer is busy right now. Try again in a minute.');
  running++;
  let released = false;
  return () => {
    if (!released) {
      running--;
      chargeCpu();
    }
    released = true;
  };
}
