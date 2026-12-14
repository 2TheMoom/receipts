import { buildReceipt } from '@/lib/build.ts';
import { admitScan, allowFresh, clientIp, LimitError } from '@/lib/guard.ts';
import { kvIncr, kvLog } from '@/lib/kv.ts';
import { scrub } from '@/lib/sanitize.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// Last line of defence: if a scan is still going this close to Vercel's 300s cut, answer instead of being killed mid-stream.
const GIVE_UP_MS = 288_000;
class OutOfTime extends Error {}
// Messages the visitor caused (a typo, an unregistered name), told apart from faults on our side.
const INPUT_MISTAKE = /^Enter an |does not resolve to an address|is not a registered \.sol name|^Invalid (ENS )?name|Illegal|disallowed|invalid label/i;
/** Error text with names and addresses taken out, so the log says what broke, not whose wallet. */
const redact = (m: string) =>
  m.replace(/0x[0-9a-fA-F]{6,}/g, '0x…').replace(/[1-9A-HJ-NP-Za-km-z]{32,44}/g, '<sol>').replace(/[^\s"'`]+\.(eth|sol|base\.eth|[a-z]{2,10})/gi, '<name>');

/** Streams progress as NDJSON lines, then the finished receipt: {"type":"result","data":{...}}. */
export async function GET(req: Request) {
  const startedAt = Date.now();
  const q = new URL(req.url).searchParams.get('q')?.trim() ?? '';
  const fresh = allowFresh(req);
  const ip = clientIp(req);
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      // Single exit point: free-text fields (progress notes, errors) are scrubbed of URLs and key values.
      let closed = false;
      const send = (o: any) => {
        if (closed) return;
        if (o && typeof o.note === 'string') o = { ...o, note: scrub(o.note) };
        if (o && typeof o.message === 'string') o = { ...o, message: scrub(o.message) };
        controller.enqueue(enc.encode(JSON.stringify(o) + '\n'));
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        if (!q || q.length > 120) throw new Error('Enter an ENS name, a Basename, a .sol name or an address.');
        const data = await Promise.race([
          buildReceipt(q, send, { fresh, admit: () => admitScan(ip), startedAt }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new OutOfTime()), GIVE_UP_MS);
          })
        ]);
        send({ type: 'result', data });
      } catch (e) {
        const raw = String((e as Error)?.message ?? e);
        const kind = e instanceof LimitError ? 'limit' : e instanceof OutOfTime ? 'timeout' : INPUT_MISTAKE.test(raw) ? 'input' : 'error';
        kvIncr(`err:${kind}:${Math.floor(Date.now() / 3_600_000)}`, 3 * 86400).catch(() => {});
        if (kind === 'error') kvLog('errlog', `${new Date().toISOString()} ${redact(scrub(raw)).slice(0, 300)}`, 50, 7 * 86400).catch(() => {});
        const message =
          kind === 'limit'
            ? (e as Error).message
            : kind === 'timeout'
              ? 'This wallet has more history than the printer could read in time, and it is busy right now. Try again in a few minutes.'
              : (e as Error).message.slice(0, 200);
        send({ type: 'error', message, limited: kind === 'limit' || kind === 'timeout' });
      } finally {
        clearTimeout(timer);
        closed = true;
        controller.close();
      }
    }
  });
  return new Response(stream, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' } });
}
