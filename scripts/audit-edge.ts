// Audit: edge-case inputs. Full scan only for an empty wallet (cheap); name-resolution checks for the rest.
import { randomBytes } from 'node:crypto';
import { buildReceipt, resolveInput } from '../src/lib/build.ts';

const empty = '0x' + randomBytes(20).toString('hex');
const t0 = Date.now();
const d = await buildReceipt(empty, () => {}, { fresh: true });
console.log(`empty wallet (${((Date.now() - t0) / 1000).toFixed(1)}s): total=${d.volume.total} chains=${d.chainsActive} firstTx=${d.firstTx ? 'yes' : 'null'} dapps=${d.dapps.length} bridges=${d.bridges.length} loudest=${d.rhythm.loudestMonth.label}(${d.rhythm.loudestMonth.count}) type=${d.type.name} gas=$${d.gas.totalUsd} perDay=${d.volume.perDay}`);

const cases = ['hello', 'thisnamedoesnotexist-zq81.eth', 'jesse.base.eth', 'zzznotreal-q81x.sol', '0x1D6038A425059545996EB14E34CFB8A3B7791EC5', '0x123', 'vitalik.eth'];
for (const c of cases) {
  try {
    const r = await resolveInput(c);
    console.log(`resolve ${JSON.stringify(c)} -> ${r.address}${r.name ? ` (${r.name})` : ''}${r.solana ? ' [solana]' : ''}`);
  } catch (e) {
    console.log(`resolve ${JSON.stringify(c)} -> ERROR: ${(e as Error).message.slice(0, 120)}`);
  }
}
export {};
