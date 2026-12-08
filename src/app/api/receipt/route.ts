import { buildReceipt } from '@/lib/build.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/** Streams progress as NDJSON lines, then the finished receipt: {"type":"result","data":{...}}. */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams.get('q')?.trim() ?? '';
  const fresh = new URL(req.url).searchParams.get('fresh') === '1';
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (o: unknown) => controller.enqueue(enc.encode(JSON.stringify(o) + '\n'));
      try {
        if (!q) throw new Error('Enter an ENS name, a Basename or a 0x address.');
        const data = await buildReceipt(q, send, { fresh });
        send({ type: 'result', data });
      } catch (e) {
        send({ type: 'error', message: (e as Error).message });
      } finally {
        controller.close();
      }
    }
  });
  return new Response(stream, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' } });
}
