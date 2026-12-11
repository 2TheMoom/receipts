import { buildReceipt } from '@/lib/build.ts';
import { admitScan, allowFresh, clientIp, LimitError } from '@/lib/guard.ts';
import { scrub } from '@/lib/sanitize.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/** Streams progress as NDJSON lines, then the finished receipt: {"type":"result","data":{...}}. */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams.get('q')?.trim() ?? '';
  const fresh = allowFresh(req);
  const ip = clientIp(req);
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      // Single exit point: free-text fields (progress notes, errors) are scrubbed of URLs and key values.
      const send = (o: any) => {
        if (o && typeof o.note === 'string') o = { ...o, note: scrub(o.note) };
        if (o && typeof o.message === 'string') o = { ...o, message: scrub(o.message) };
        controller.enqueue(enc.encode(JSON.stringify(o) + '\n'));
      };
      try {
        if (!q || q.length > 120) throw new Error('Enter an ENS name, a Basename, a .sol name or an address.');
        const data = await buildReceipt(q, send, { fresh, admit: () => admitScan(ip) });
        send({ type: 'result', data });
      } catch (e) {
        send({ type: 'error', message: e instanceof LimitError ? e.message : (e as Error).message.slice(0, 200), limited: e instanceof LimitError });
      } finally {
        controller.close();
      }
    }
  });
  return new Response(stream, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' } });
}
