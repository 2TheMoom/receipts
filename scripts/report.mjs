const U = process.env.UPSTASH_REDIS_REST_URL, T = process.env.UPSTASH_REDIS_REST_TOKEN;
const c = (cmd) => fetch(U, { method: 'POST', headers: { Authorization: `Bearer ${T}` }, body: JSON.stringify(cmd) }).then((r) => r.json());
const now = Math.floor(Date.now() / 3_600_000);
const rows = [];
for (let h = 499217; h <= now; h++) {
  const ks = ['err:limit', 'err:timeout', 'err:error', 'rl:all', 'err:input'].map((k) => `receipts:${k}:${h}`);
  const r = (await c(['MGET', ...ks])).result;
  if (r.some(Boolean)) rows.push(`${new Date(h * 3_600_000).toISOString().slice(5, 13)}h  busy=${r[0] ?? 0} timeout=${r[1] ?? 0} error=${r[2] ?? 0} input=${r[4] ?? 0}`);
}
console.log(rows.join('\n'));
const days = [...Array(30)].map((_, i) => `receipts:cpu:${new Date(Date.now() - i * 864e5).toISOString().slice(0, 10)}`);
const v = (await c(['MGET', ...days])).result.map(Number).map((x) => x || 0);
console.log('cpu today', v[0].toFixed(0), 'yesterday', v[1].toFixed(0), '30d', v.reduce((a, b) => a + b, 0).toFixed(0));
console.log((await c(['LRANGE', 'receipts:errlog', '0', '49'])).result.join('\n') || 'errlog empty');
