import { scrub } from '../src/lib/sanitize.ts';
const k = process.env.ALCHEMY_API_KEY!.trim();
const fake = `HTTP request failed.\n\nURL: https://eth-mainnet.g.alchemy.com/v2/${k}\nRequest body: {"method":"eth_call"}`;
const out = scrub(fake);
console.log('leaks key:', out.includes(k), '| contains url:', /https?:\/\//.test(out), '|', JSON.stringify(out));
console.log(JSON.stringify(scrub('Etherscan said: rate limit, retry ?apikey=ABCDEF123456')));
export {};
