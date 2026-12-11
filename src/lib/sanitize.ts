/**
 * Scrubs anything secret out of text that is sent to the browser (errors, progress notes).
 * Library errors (e.g. viem) embed the full RPC URL, and our RPC URLs contain API keys.
 */
const SECRET_ENV = ['ALCHEMY_API_KEY', 'ETHERSCAN_API_KEY', 'BLOCKSCOUT_API_KEY', 'CDP_CLIENT_KEY', 'UPSTASH_REDIS_REST_TOKEN', 'ADMIN_TOKEN'];

export function scrub(text: string): string {
  let out = String(text ?? '');
  for (const name of SECRET_ENV) {
    const v = process.env[name]?.trim();
    if (v && v.length >= 8) out = out.split(v).join('***');
  }
  // Drop URLs entirely (they can carry keys in the path or query) and anything that looks like a key param.
  out = out.replace(/https?:\/\/[^\s"'<>)]+/gi, '[endpoint]').replace(/(apikey|api_key|token|key)=([^&\s"']+)/gi, '$1=***');
  return out.slice(0, 240);
}
