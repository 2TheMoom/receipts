import { buildReceipt } from '@/lib/build.ts';
import { admitScan, allowFresh, clientIp, LimitError } from '@/lib/guard.ts';
import { kvIncr } from '@/lib/kv.ts';
import { scrub } from '@/lib/sanitize.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// Last line of defence: if a scan is still going this close to Vercel's 300s cut, answer instead of being killed mid-stream.
const GIVE_UP_MS = 288_000;
class OutOfTime extends Error {}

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
        const kind = e instanceof LimitError ? 'limit' : e instanceof OutOfTime ? 'timeout' : 'error';
        kvIncr(`err:${kind}:${Math.floor(Date.now() / 3_600_000)}`, 3 * 86400).catch(() => {});
        const message =
          kind === 'limit'
            ? (e as Error).message
            : kind === 'timeout'
              ? 'This wallet has more history than the printer could read in time, and it is busy right now. Try again in a few minutes.'
              : (e as Error).message.slice(0, 200);
        send({ type: 'error', message, limited: kind !== 'error' });
      } finally {
        clearTimeout(timer);
        closed = true;
        controller.close();
      }
    }
  });
  return new Response(stream, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' } });
}
