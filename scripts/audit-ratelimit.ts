// Audit: the per-IP limit admits 6 new scans per hour and refuses the 7th (uses the shared Upstash counters).
import { admitScan, LimitError } from '../src/lib/guard.ts';

const ip = `audit-test-${Date.now()}`;
const results: string[] = [];
for (let i = 1; i <= 7; i++) {
  try {
    const release = await admitScan(ip);
    release();
    results.push(`${i}: allowed`);
  } catch (e) {
    results.push(`${i}: ${e instanceof LimitError ? 'REFUSED' : 'error ' + (e as Error).message}`);
  }
}
console.log(results.join(' | '));
console.log('store:', process.env.UPSTASH_REDIS_REST_URL ? 'Upstash (shared across instances)' : 'memory (per instance)');
export {};
