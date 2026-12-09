import { Connection, PublicKey } from '@solana/web3.js';
import { inflateSync } from 'node:zlib';
const conn = new Connection(`https://solana-mainnet.g.alchemy.com/v2/${process.env.ALCHEMY_API_KEY!.trim()}`);
const ids = ['3i5JeuZuUxeKtVysUnwQNGerJP2bSMX9fTFfS4Nxe3Br', '72K97smKVfVtf1fam4s5w2D2msLTeHwoKsjQn9uqVg17', '85F1bj5k85LZxzHM35epKtHD5E11HcYsxLpV8VbyT6od', 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95', 'CLEANALo6FtS6quqTTEXDGFFTuSKMkeKGgcweeiPRJzK', 'DeJBGdMFa1uynnnKiwrVioatTuHmNLpyFKnmB5kaFdzQ', 'mERKcfxMC5SqJn4Ld4BUris3WKZZ1ojjWJ3A3J5CKxv'];
for (const id of ids) {
  const pid = new PublicKey(id);
  const [base] = PublicKey.findProgramAddressSync([], pid);
  const idlAddr = await PublicKey.createWithSeed(base, 'anchor:idl', pid);
  const acc = await conn.getAccountInfo(idlAddr);
  if (!acc) { console.log(id.slice(0, 8), '-> no IDL'); continue; }
  const len = acc.data.readUInt32LE(40);
  try {
    const idl = JSON.parse(inflateSync(acc.data.subarray(44, 44 + len)).toString());
    console.log(id.slice(0, 8), '->', idl.metadata?.name ?? idl.name, idl.metadata?.description ? `(${String(idl.metadata.description).slice(0, 60)})` : '');
  } catch (e) { console.log(id.slice(0, 8), '-> IDL unreadable'); }
}
export {};
