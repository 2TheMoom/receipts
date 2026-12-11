const K = process.env.ALCHEMY_API_KEY!.trim(); const E = process.env.ETHERSCAN_API_KEY!.trim();
const ME = '0x1d6038a425059545996eb14e34cfb8a3b7791ec5';
const rpc = async (slug: string, method: string, params: unknown[]) => (await (await fetch(`https://${slug}.g.alchemy.com/v2/${K}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
// 1) Ethereum: any type-4 (EIP-7702) tx from me in 2026, and what does it carry?
const eth = await (await fetch(`https://api.etherscan.io/v2/api?chainid=1&module=account&action=txlist&address=${ME}&startblock=24136053&sort=asc&page=1&offset=200&apikey=${E}`)).json();
const mine = eth.result.filter((t: any) => t.from.toLowerCase() === ME);
let type4 = 0; const nonces = new Set<number>();
for (const t of mine) { nonces.add(Number(t.nonce)); const tx = (await rpc('eth-mainnet', 'eth_getTransactionByHash', [t.hash])).result; if (tx?.type === '0x4') { type4++; console.log('ETH type-4 tx', t.hash.slice(0, 14), 'nonce', t.nonce, 'auths', tx.authorizationList?.length, 'auth nonces', tx.authorizationList?.map((a: any) => parseInt(a.nonce, 16)).join(',')); } }
const ns = [...nonces].sort((a, b) => a - b); const gaps: number[] = []; for (let n = ns[0]; n <= ns[ns.length - 1]; n++) if (!nonces.has(n)) gaps.push(n);
console.log(`ETH: ${mine.length} txs, nonces ${ns[0]}..${ns[ns.length - 1]}, missing nonces in that range: ${gaps.join(',') || 'none'}, type-4 txs: ${type4}`);
// 2) Sei: which listed txs don't look like normal EVM txs?
const sei = await (await fetch(`https://api.etherscan.io/v2/api?chainid=1329&module=account&action=txlist&address=${ME}&startblock=0&sort=asc&page=1&offset=200&apikey=${E}`)).json();
const s26 = sei.result.filter((t: any) => Number(t.timeStamp) >= 1767225600 && t.from.toLowerCase() === ME);
console.log(`Sei 2026 txs from me: ${s26.length}; nonces: ${s26.map((t: any) => t.nonce).join(',')}`);
for (const t of s26.slice(0, 20)) console.log(`  ${new Date(t.timeStamp * 1000).toISOString().slice(0, 16)} nonce ${t.nonce} to ${String(t.to).slice(0, 10)} fn ${(t.functionName || t.methodId || '').slice(0, 30)} isError ${t.isError}`);
// 3) Arc: does the RPC answer historical nonce queries?
const head = parseInt((await rpc('arc-mainnet', 'eth_blockNumber', [])).result, 16);
console.log('Arc head', head, 'nonce latest', JSON.stringify((await rpc('arc-mainnet', 'eth_getTransactionCount', [ME, 'latest'])).result), 'block 1:', JSON.stringify((await rpc('arc-mainnet', 'eth_getBlockByNumber', ['0x1', false])).result?.timestamp ?? (await rpc('arc-mainnet', 'eth_getBlockByNumber', ['0x1', false])).error));
export {};
