export type ChainKey = string;

/** A transaction signed by the wallet (from === wallet). */
export interface Tx {
  chain: ChainKey;
  hash: string;
  ts: number; // unix seconds
  to: string | null; // lowercase, null for contract creation
  valueWei: string; // native value sent
  feeWei: string; // total fee paid (best available)
  selector: string | null; // 4-byte method id, null for plain sends
  method: string | null; // decoded method name when the source gives one
  ok: boolean;
  created: string | null; // deployed contract address
  block?: number; // block number, when the source gives it (used for log-index fallbacks)
  events?: import('./events.ts').TxEvent[]; // app/bridge facts decoded from logs
  appHint?: { name: string; kind: 'Other' | 'Infra' }; // behavior-based label when the contract/program has no public name
}

/** A token movement touching the wallet, from any tx (signed or not). */
export interface TokenMove {
  chain: ChainKey;
  hash: string;
  ts: number;
  token: string; // lowercase contract
  symbol: string;
  kind: 'erc20' | 'erc721' | 'erc1155';
  amount: number; // decimal-adjusted (1 for NFTs unless 1155 qty)
  dir: 'in' | 'out';
  counterparty: string; // lowercase
  mint: boolean; // came from the zero address
}

export interface ChainData {
  chain: ChainKey;
  signedCount: number; // exact count of txs signed in the period
  txs: Tx[]; // detailed txs (may be fewer than signedCount)
  moves: TokenMove[];
  source: string;
  partial: boolean;
  authNonces?: number; // nonces spent by self-sponsored 7702 upgrades (explorer lists can't show them)
  monthly?: number[]; // exact txs signed per month (from the nonce), when txs is only a partial list
}

export type Progress =
  | { type: 'resolve'; input: string; address: string; name: string | null }
  | { type: 'chain'; chain: ChainKey; status: 'reading' | 'done' | 'failed'; count?: number; note?: string }
  | { type: 'step'; label: string };

export interface ReceiptData {
  version: 1;
  address: string;
  name: string | null;
  period: { from: number; to: number };
  generatedAt: number;
  coverage: { chain: ChainKey; signed: number; detailed: number; source: string; partial: boolean; failed?: boolean }[];
  firstTx: null | {
    chain: ChainKey;
    hash: string;
    ts: number;
    action: string;
    via: string | null;
    paid: string | null;
    got: string | null;
    feeUsd: number | null;
    explorerUrl: string;
  };
  volume: {
    total: number;
    perDay: number;
    byChain: { chain: ChainKey; label: string; count: number }[];
    busiestDay: { date: string; count: number } | null;
  };
  gas: {
    totalUsd: number;
    byChain: { chain: ChainKey; label: string; usd: number; txs: number }[];
    priciest: { usd: number; chain: ChainKey; date: string; hash: string } | null;
    cheapest: { usd: number; chain: ChainKey; date: string; hash: string } | null;
  };
  dapps: { name: string; kind: string; count: number; chains: ChainKey[]; contract?: { chain: ChainKey; addr: string } }[];
  otherDapps: { count: number; txs: number };
  bridges: { name: string; trips: number; usd: number }[];
  bridgeTotals: { trips: number; usd: number };
  favRoute: null | { from: string; to: string; count: number };
  rhythm: {
    months: { label: string; count: number }[];
    loudestMonth: { label: string; count: number };
    busiestWeekday: string;
    busiestHour: number;
    nightShare: number; // 0..1, txs between 00:00 and 05:00 UTC
  };
  biggests: {
    biggestMove: null | { usd: number; label: string; detail: string; date: string; hash: string; chain: ChainKey };
    tokensTouched: number;
    nftsMinted: number;
    contractsDeployed: number;
    longestStreak: number;
    activeDays: number;
  };
  type: { name: string; blurb: string; facts: { label: string; value: string }[] };
  hyperliquid: null | { trades: number; tradesCapped?: boolean; volumeUsd: number; feesUsd: number; pnlUsd: number; transfers: number; topCoins: { coin: string; volumeUsd: number }[]; firstTs: number | null };
  chainsActive: number;
  chainsScanned: number;
}
