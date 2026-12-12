import { decodeEventLog, parseAbi, toEventSelector } from 'viem';

/**
 * Reads what a tx actually did from its event logs, independent of which contract was called:
 * - LI.FI emits the app that sent the tx ("integrator", e.g. jumper.exchange) and the bridge that carried it.
 * - Bridges emit their own send events (Hyperlane Dispatch, LayerZero PacketSent, Wormhole, CCTP, Across, Bungee).
 * Topic hashes are computed from the signatures, so a signature we got wrong simply never matches.
 */
export interface TxEvent {
  kind: 'lifi-bridge' | 'lifi-swap' | 'bridge';
  app?: string; // consumer app (LI.FI integrator)
  bridge?: string; // protocol that carried the funds
}
export interface RawLog { address: string; topics: string[]; data: string }

const LIFI_ABI = parseAbi([
  'event LiFiTransferStarted((bytes32 transactionId, string bridge, string integrator, address referrer, address sendingAssetId, address receiver, uint256 minAmount, uint256 destinationChainId, bool hasSourceSwaps, bool hasDestinationCall) bridgeData)',
  'event LiFiGenericSwapCompleted(bytes32 indexed transactionId, string integrator, string referrer, address receiver, address fromAssetId, address toAssetId, uint256 fromAmount, uint256 toAmount)'
]);
const LIFI_STARTED = toEventSelector(LIFI_ABI[0]);
const LIFI_SWAP = toEventSelector(LIFI_ABI[1]);

/** Bridge send events identified by topic only (no decoding needed). */
const BRIDGE_TOPICS = new Map<string, string>(
  (
    [
      ['Dispatch(address,uint32,bytes32,bytes)', 'Hyperlane'],
      ['SentTransferRemote(uint32,bytes32,uint256)', 'Hyperlane'],
      ['PacketSent(bytes,bytes,address)', 'LayerZero'],
      ['LogMessagePublished(address,uint64,uint32,bytes,uint8)', 'Wormhole'],
      ['DepositForBurn(uint64,address,uint256,address,bytes32,uint32,bytes32,bytes32)', 'Circle CCTP'],
      ['DepositForBurn(address,uint256,address,bytes32,uint32,bytes32,bytes32,uint256,uint32,bytes)', 'Circle CCTP'],
      ['V3FundsDeposited(address,address,uint256,uint256,uint256,uint32,uint32,uint32,uint32,address,address,address,bytes)', 'Across'],
      ['FundsDeposited(bytes32,bytes32,uint256,uint256,uint256,uint256,uint32,uint32,uint32,bytes32,bytes32,bytes32,bytes)', 'Across'],
      ['SocketBridge(uint256,address,uint256,bytes32,address,address,bytes32)', 'Bungee']
    ] as const
  ).map(([sig, name]) => [toEventSelector(`event ${sig}`).toLowerCase(), name])
);
/** LI.FI event topics, for log-index lookups when a receipt is no longer available from RPC. */
export const LIFI_TOPICS = [LIFI_STARTED, LIFI_SWAP];
export const INTERESTING_TOPICS = new Set([LIFI_STARTED.toLowerCase(), LIFI_SWAP.toLowerCase(), ...BRIDGE_TOPICS.keys()]);

export function appFromIntegrator(integrator: string): string {
  const i = integrator.trim().toLowerCase();
  if (!i) return 'LI.FI';
  if (i.startsWith('jumper')) return 'Jumper';
  // Integrator keys of other front ends that route through LI.FI.
  // _arbitrum: INTEGRATOR_ID in OffchainLabs/arbitrum-token-bridge (api/crosschain-transfers/lifi.ts), the official bridge UI.
  const KNOWN: Record<string, string> = { _arbitrum: 'Arbitrum Bridge' };
  if (KNOWN[i]) return KNOWN[i];
  if (i.startsWith('ambire')) return 'Ambire'; // ambire-extension-prod, ambire-wallet...
  // A key that is already an app name ("Superfluid") is shown as one; codes like "_arbitrum" or "x-prod-2" are not.
  const raw = integrator.trim();
  if (/^[A-Za-z][A-Za-z0-9 .]{2,30}$/.test(raw) && !/\b(prod|dev|test|staging)\b/i.test(raw)) return raw[0].toUpperCase() + raw.slice(1);
  return `LI.FI (${integrator.trim()})`;
}

export function bridgeName(raw: string): string {
  const b = raw.trim().toLowerCase();
  const table: [RegExp, string][] = [
    [/^relay/, 'Relay'],
    [/^mayan/, 'Mayan'],
    [/^stargate/, 'Stargate'],
    [/^across/, 'Across'],
    [/gas\.?zip/, 'Gas.zip'],
    [/^hop/, 'Hop'],
    [/cbridge|celer/, 'Celer'],
    [/^symbiosis/, 'Symbiosis'],
    [/^squid/, 'Squid'],
    [/^glacis/, 'Glacis'],
    [/^eco/, 'Eco'],
    [/^chainflip/, 'Chainflip'],
    [/^allbridge/, 'Allbridge'],
    [/debridge|^dln/, 'deBridge'],
    [/^hyperlane/, 'Hyperlane'],
    [/^cctp|circle/, 'Circle CCTP'],
    [/^polygon/, 'Polygon Bridge'],
    [/^arbitrum/, 'Arbitrum Bridge'],
    [/^optimism/, 'OP Bridge'],
    [/^omni|^gnosis/, 'Gnosis Bridge'],
    [/^thorswap|^thorchain/, 'THORChain'],
    [/^near/, 'NEAR Intents'],
    [/^polymer/, 'Polymer'],
    [/^lifi.?intents/, 'LI.FI Intents'],
    [/^layerswap/, 'Layerswap']
  ];
  for (const [re, name] of table) if (re.test(b)) return name;
  return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : 'Unknown bridge';
}

export function decodeEvents(logs: RawLog[]): TxEvent[] {
  const out: TxEvent[] = [];
  for (const log of logs) {
    const t0 = log.topics?.[0]?.toLowerCase();
    if (!t0 || !INTERESTING_TOPICS.has(t0)) continue;
    try {
      if (t0 === LIFI_STARTED.toLowerCase()) {
        const ev: any = decodeEventLog({ abi: LIFI_ABI, data: log.data as `0x${string}`, topics: log.topics as any });
        out.push({ kind: 'lifi-bridge', app: appFromIntegrator(ev.args.bridgeData.integrator), bridge: bridgeName(ev.args.bridgeData.bridge) });
      } else if (t0 === LIFI_SWAP.toLowerCase()) {
        const ev: any = decodeEventLog({ abi: LIFI_ABI, data: log.data as `0x${string}`, topics: log.topics as any });
        out.push({ kind: 'lifi-swap', app: appFromIntegrator(ev.args.integrator) });
      } else {
        out.push({ kind: 'bridge', bridge: BRIDGE_TOPICS.get(t0)! });
      }
    } catch {
      /* undecodable variant: ignore */
    }
  }
  return out;
}

/** Keep only logs we care about, so stored txs stay small. */
export const keepLogs = (logs: any[] | undefined): RawLog[] =>
  (logs ?? []).filter((l) => INTERESTING_TOPICS.has(String(l.topics?.[0] ?? '').toLowerCase())).map((l) => ({ address: String(l.address).toLowerCase(), topics: l.topics, data: l.data }));
