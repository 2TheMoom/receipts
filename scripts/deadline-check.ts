// Checks that fetchJson gives up at the request deadline instead of retrying for minutes.
import http from 'node:http';
import { fetchJson } from '../src/lib/http.ts';
import { withDeadline, settleBy } from '../src/lib/deadline.ts';

const srv = http.createServer(() => {}).listen(0); // never answers
const port = (srv.address() as any).port;
const t = Date.now();
const r = await withDeadline(Date.now() + 1500, () => fetchJson(`http://127.0.0.1:${port}/`).then(() => 'answered', (e) => `failed: ${e.name || e.message}`));
console.log('fetch under 1.5s deadline:', r, `${Date.now() - t}ms`);
const t2 = Date.now();
const s = await settleBy(new Promise((r) => setTimeout(() => r('late'), 5000)), Date.now() + 300, 'fallback');
console.log('settleBy:', s, `${Date.now() - t2}ms`);
srv.close();
process.exit(0);
