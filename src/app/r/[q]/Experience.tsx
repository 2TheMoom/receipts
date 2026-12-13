'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Logo } from '../../Logo';
import { Credit } from '../../Credit';
import type { ChainKey, Progress, ReceiptData } from '@/lib/types.ts';
import { EVM_CHAINS } from '@/lib/chains.ts';
import { CHAIN_LABEL, coverageNote, dateLong, dateShort, displayName, int, intoYear, summaryLines, timeUtc, usd } from '@/lib/format.ts';

type ChainState = { status: 'waiting' | 'reading' | 'done' | 'failed'; count?: number; note?: string };
const NETWORKS = EVM_CHAINS.length;
const RED = '#B3261E';
const INK = '#1B1B19';

/** Pre-filled GitHub issue for a wrong app name. Lists the apps and their contracts only, never the wallet. */
function wrongNameUrl(dapps: ReceiptData['dapps']): string {
  const lines = dapps.map((a, i) => `${i + 1}. ${a.name}${a.contract ? ` (${CHAIN_LABEL[a.contract.chain] ?? a.contract.chain} ${a.contract.addr})` : ''}`);
  const body = [
    'Receipts showed these app names. Which one is wrong, and what should it be called?',
    '',
    ...lines,
    '',
    'Wrong one: ',
    'Should be: ',
    'Source (site, docs or explorer link): '
  ].join('\n');
  const q = new URLSearchParams({ title: 'Wrong app name', labels: 'wrong-name', body });
  return `https://github.com/2TheMoom/receipts/issues/new?${q}`;
}
const pad2 = (n: number) => String(n).padStart(2, '0');

export function Experience({ q }: { q: string }) {
  const [phase, setPhase] = useState<'reading' | 'printing' | 'torn'>('reading');
  const [chains, setChains] = useState<Record<ChainKey, ChainState>>({});
  const [resolved, setResolved] = useState<{ address: string; name: string | null } | null>(null);
  const [stepLabel, setStepLabel] = useState<string | null>(null);
  const [data, setData] = useState<ReceiptData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false); // refused or out of time under load: not a fault in the wallet
  const [step, setStep] = useState(0);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const fresh = new URLSearchParams(window.location.search).get('fresh') === '1';
    (async () => {
      try {
        const res = await fetch(`/api/receipt?q=${encodeURIComponent(q)}${fresh ? '&fresh=1' : ''}`);
        const reader = res.body!.getReader();
        const dec = new TextDecoder();
        let buf = '';
        let gotEnd = false;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let nl;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl);
            buf = buf.slice(nl + 1);
            if (!line.trim()) continue;
            const msg = JSON.parse(line) as Progress | { type: 'result'; data: ReceiptData } | { type: 'error'; message: string; limited?: boolean };
            if (msg.type === 'resolve') setResolved({ address: msg.address, name: msg.name });
            else if (msg.type === 'chain') setChains((s) => ({ ...s, [msg.chain]: { status: msg.status, count: msg.count ?? s[msg.chain]?.count, note: msg.note } }));
            else if (msg.type === 'step') setStepLabel(msg.label);
            else if (msg.type === 'result') {
              setData(msg.data);
              gotEnd = true;
              setPhase('printing');
              setStep(0);
            } else if (msg.type === 'error') {
              setBusy(!!msg.limited);
              setError(msg.message);
              gotEnd = true;
            }
          }
        }
        // The stream ended with neither a receipt nor an error: the server was cut off.
        if (!gotEnd) {
          setBusy(true);
          setError('The printer was cut off mid-print, usually because it is very busy. Try again in a few minutes.');
        }
      } catch {
        setBusy(true);
        setError('Lost the connection to the printer. Check your signal and try again.');
      }
    })();
  }, [q]);

  if (phase === 'torn' && data) return <Torn data={data} q={q} onReprint={() => { setStep(0); setPhase('printing'); }} />;

  const who = data ? displayName(data) : resolved?.name ?? (resolved ? `${resolved.address.slice(0, 6)}…${resolved.address.slice(-4)}` : q);
  const isSolana = /\.sol$/i.test(q) || (!!resolved && !resolved.address.startsWith('0x'));
  const lines = data ? summaryLines(data) : [];
  const printedCount = step === 9 ? 8 : Math.max(0, step - 1);

  let counterLabel = 'STATUS';
  let counter = 'READING';
  let buttonLabel = 'READING…';
  if (error) { counter = busy ? 'BUSY' : 'JAMMED'; buttonLabel = 'TRY AGAIN'; }
  else if (data) {
    counterLabel = step === 9 ? 'STATUS' : 'LINE';
    counter = step === 9 ? 'PRINTED' : `${pad2(step)} / 08`;
    buttonLabel = step === 9 ? 'REPRINT' : data.volume.total === 0 ? 'PRINT BLANK' : step === 8 ? 'FINISH' : `PRINT LINE ${pad2(step + 1)}`;
  }
  const onButton = () => {
    if (error) return window.location.reload();
    if (!data) return;
    // Nothing signed this year: skip the eight empty lines and go straight to the blank receipt.
    if (data.volume.total === 0) return setStep((s) => (s === 9 ? 0 : 9));
    setStep((s) => (s === 9 ? 0 : s + 1));
  };

  return (
    <div className="stage">
      <header className="stage-head">
        <a href="/" className="brand"><Logo /><span>receipts</span></a>
        {data ? <button type="button" className="chip" onClick={() => setPhase('torn')}>Skip to receipt</button> : <span className="chip sm" aria-label="Read-only: nothing to sign">read-only</span>}
      </header>
      <main className="stage-main">
        <div className="paper-window">
          <div className="zig-up" aria-hidden="true" />
          <div className="paper" aria-live="polite">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 }}>
              <span style={{ fontWeight: 800, letterSpacing: 5 }}>RECEIPTS</span>
              <span className="muted" style={{ fontSize: 12 }}>{who} · 2026</span>
            </div>
            <div className="dash" />

            {!data && (
              <>
                {Object.entries(chains)
                  .filter(([, s]) => (s.status === 'done' && (s.count ?? 0) > 0) || s.status === 'failed' || (s.status === 'reading' && s.note))
                  .map(([c, s]) => (
                    <div key={c} className="lead ink" style={{ fontSize: 13 }}>
                      <span>{CHAIN_LABEL[c].toUpperCase()}</span>
                      <span className="dots" />
                      <span style={{ fontWeight: 700, color: s.status === 'failed' ? RED : undefined }} className={s.status === 'reading' ? 'blink' : undefined}>
                        {s.status === 'done' ? `${int(s.count ?? 0)} ${s.note === 'trades' ? 'trades' : 'txs'}` : s.status === 'failed' ? 'SKIPPED' : (s.note ?? '').replace(/^reading /, '')}
                      </span>
                    </div>
                  ))}
                {!isSolana && (() => {
                  const scanned = Object.entries(chains).filter(([c, s]) => c !== 'hyperliquid' && (s.status === 'done' || s.status === 'failed')).length;
                  return (
                    <div className="lead" style={{ fontSize: 13 }}>
                      <span className="muted">SCANNED</span><span className="dots" />
                      <span className={scanned < NETWORKS ? 'blink' : undefined} style={{ fontWeight: 700 }}>{scanned} / {NETWORKS} NETWORKS</span>
                    </div>
                  );
                })()}
                <div className="dash" style={{ marginTop: 2 }} />
                <div className="spot">
                  <span className="kicker">{error ? (busy ? 'PRINTER BUSY' : 'PAPER JAM') : 'WARMING UP'}</span>
                  <span className="big" style={{ fontSize: 30 }}>{error ? (busy ? 'Not just yet.' : 'Could not print.') : stepLabel ? 'Adding it up…' : 'Reading the chain…'}</span>
                  <span style={{ lineHeight: 1.6 }}>{error ?? (stepLabel ? `Now ${stepLabel}.` : isSolana ? 'Reading every Solana transaction you signed in 2026.' : `Checking ${NETWORKS} networks and Hyperliquid for everything you signed in 2026. Busy wallets take a minute or two.`)}</span>
                </div>
              </>
            )}

            {data && (
              <>
                {lines.slice(0, printedCount).map((l) => (
                  <div key={l.no} className="lead" style={{ fontSize: 13 }}>
                    <span className="muted">{l.no}</span><span>{l.label}</span><span className="dots" />
                    <span style={{ fontWeight: 700, color: l.accent ? RED : undefined }}>{l.value}</span>
                  </div>
                ))}
                {printedCount > 0 && <div className="dash" style={{ marginTop: 2 }} />}
                <Spotlight key={step} step={step} data={data} onTear={() => setPhase('torn')} />
              </>
            )}
          </div>
        </div>

        <div className="printer">
          <div className="slot" style={{ height: 10, margin: '0 4px' }} />
          <div className="printer-row">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className={`led${!data && !error ? ' blink' : ''}`} style={{ background: error && !busy ? RED : error ? 'var(--amber)' : step === 9 ? 'var(--green)' : 'var(--amber)' }} />
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span className="counter-label">{counterLabel}</span>
                <span className="counter">{counter}</span>
              </span>
            </div>
            <button type="button" className="feed-btn" onClick={onButton} disabled={!data && !error}>{buttonLabel}</button>
          </div>
        </div>
      </main>
    </div>
  );
}

function Spotlight({ step, data: d, onTear }: { step: number; data: ReceiptData; onTear: () => void }) {
  const maxChain = Math.max(1, ...d.volume.byChain.map((c) => c.count));
  if (step === 0)
    return (
      <div className="spot ink">
        <span className="kicker">READY TO PRINT</span>
        <span className="big">{displayName(d)}</span>
        <span style={{ lineHeight: 1.6 }}>
          {d.volume.total === 0
            ? 'No transactions signed in 2026 yet, on any chain we read. Press the button for a blank receipt.'
            : `8 lines from ${int(d.volume.total)} transactions on ${d.chainsActive} chains${d.hyperliquid ? ', plus Hyperliquid' : ''}. Press the button on the printer.`}
        </span>
      </div>
    );
  if (step === 1) {
    const f = d.firstTx;
    if (!f) return <div className="spot ink"><span className="kicker">LINE 01 · FIRST TX OF 2026</span><span className="big">No txs yet</span><span>This wallet hasn't signed anything in 2026.</span></div>;
    const what = [f.action, f.paid, f.got ? `for ${f.got}` : null].filter(Boolean).join(' ');
    return (
      <div className="spot ink">
        <span className="kicker">LINE 01 · FIRST TX OF 2026</span>
        <span className="muted">{dateLong(f.ts)}</span>
        <span className="big">{timeUtc(f.ts)}</span>
        <span style={{ lineHeight: 1.6 }}>{intoYear(f.ts, d.period.from)} {what} on {CHAIN_LABEL[f.chain]}{f.via ? <>, via <b>{f.via}</b></> : null}.</span>
        <a className="chip sm" style={{ alignSelf: 'flex-start' }} href={f.explorerUrl} target="_blank" rel="noreferrer">View tx {f.hash.slice(0, 6)}…{f.hash.slice(-4)}</a>
      </div>
    );
  }
  if (step === 2)
    return (
      <div className="spot ink">
        <span className="kicker">LINE 02 · VOLUME</span>
        <span className="big">{int(d.volume.total)} txs</span>
        <span className="muted" style={{ fontSize: 13, marginTop: -4 }}>across {d.chainsActive} chains · about {d.volume.perDay.toFixed(1)} a day</span>
        {d.volume.byChain.slice(0, 5).map((c, i) => (
          <div key={c.chain} className="bars">
            <span>{c.label}</span>
            <div style={{ height: 8, width: `${(c.count / maxChain) * 100}%`, minWidth: 2, background: i === 0 ? RED : INK }} />
            <span style={{ textAlign: 'right', fontWeight: 700 }}>{int(c.count)}</span>
          </div>
        ))}
        <MoreChains d={d} shown={5} />
        {d.hyperliquid && <Hyper d={d} />}
      </div>
    );
  if (step === 3) {
    const top = d.gas.byChain[0];
    const busiest = d.volume.byChain[0];
    const busiestGas = d.gas.byChain.find((g) => g.chain === busiest?.chain);
    return (
      <div className="spot ink">
        <span className="kicker">LINE 03 · GAS</span>
        <span className="big">{usd(d.gas.totalUsd)}</span>
        <span style={{ lineHeight: 1.6 }}>
          {top ? <>{top.label} ate <b>{usd(top.usd)}</b> of it.</> : null}{' '}
          {busiest && busiestGas && busiest.chain !== top?.chain && !d.coverage.find((c) => c.chain === busiest.chain)?.partial ? <>{busiest.label} carried {Math.round((busiest.count / d.volume.total) * 100)}% of your txs for just <b>{usd(busiestGas.usd)}</b>.</> : null}
        </span>
        {d.gas.priciest && <span className="muted" style={{ fontSize: 13 }}>Priciest tx {usd(d.gas.priciest.usd)} on {CHAIN_LABEL[d.gas.priciest.chain]}, {d.gas.priciest.date}</span>}
      </div>
    );
  }
  if (step === 4)
    return (
      <div className="spot ink">
        <span className="kicker">LINE 04 · TOP 5 DAPPS</span>
        {d.dapps.length === 0 && <span>No dapps this year. Just sends.</span>}
        {d.dapps.map((a, i) => (
          <div key={a.name} className="rank-row" style={{ gridTemplateColumns: '26px minmax(0,1fr) 70px 40px' }}>
            <span style={{ fontWeight: 800, fontSize: 18, color: i === 0 ? RED : INK }}>{i + 1}</span>
            <span style={{ fontWeight: 700, fontSize: 15, overflow: 'hidden', textOverflow: 'ellipsis' }}>{a.name}</span>
            <span className="muted" style={{ fontSize: 12 }}>{a.kind}</span>
            <span style={{ textAlign: 'right', fontWeight: 700 }}>{int(a.count)}</span>
          </div>
        ))}
        {d.otherDapps.txs > 0 && <span className="muted" style={{ fontSize: 12 }}>+ {d.otherDapps.count} other apps and unnamed contracts, {int(d.otherDapps.txs)} txs</span>}
      </div>
    );
  if (step === 5)
    return (
      <div className="spot ink">
        <span className="kicker">LINE 05 · TOP 5 BRIDGES</span>
        {d.bridges.length === 0 && <span>You stayed put. No bridges this year.</span>}
        {d.bridges.length > 0 && (
          <div className="rank-row muted" style={{ gridTemplateColumns: '26px minmax(0,1fr) 40px 72px', fontSize: 11 }}><span>#</span><span>BRIDGE</span><span style={{ textAlign: 'right' }}>TRIPS</span><span style={{ textAlign: 'right' }}>MOVED</span></div>
        )}
        {d.bridges.slice(0, 5).map((b, i) => (
          <div key={b.name} className="rank-row" style={{ gridTemplateColumns: '26px minmax(0,1fr) 40px 72px' }}>
            <span style={{ fontWeight: 800, fontSize: 18, color: i === 0 ? RED : INK }}>{i + 1}</span>
            <span style={{ fontWeight: 700, fontSize: 15 }}>{b.name}</span>
            <span style={{ textAlign: 'right' }}>{int(b.trips)}</span>
            <span style={{ textAlign: 'right', fontWeight: 700 }}>{b.usd >= 1 ? usd(b.usd) : "-"}</span>
          </div>
        ))}
        {d.favRoute && <div className="lead" style={{ fontSize: 13 }}><span>FAV ROUTE</span><span className="dots" /><span style={{ fontWeight: 700 }}>{d.favRoute.from} → {d.favRoute.to} ×{d.favRoute.count}</span></div>}
      </div>
    );
  if (step === 6) {
    const r = d.rhythm;
    return (
      <div className="spot ink">
        <span className="kicker">LINE 06 · RHYTHM</span>
        <span className="big">{r.loudestMonth.label}</span>
        <span style={{ lineHeight: 1.6 }}>Your loudest month, {int(r.loudestMonth.count)} itemized txs. {r.busiestWeekday.charAt(0) + r.busiestWeekday.slice(1).toLowerCase()}s were busiest, peak hour {pad2(r.busiestHour)}:00 UTC.{r.nightShare >= 0.3 ? ` ${Math.round(r.nightShare * 100)}% landed between midnight and 5am UTC. Night shift.` : ''}</span>
      </div>
    );
  }
  if (step === 7) {
    const b = d.biggests;
    return (
      <div className="spot ink">
        <span className="kicker">LINE 07 · BIGGESTS</span>
        <span className="big">{b.biggestMove?.label ?? '-'}</span>
        {b.biggestMove && <span style={{ lineHeight: 1.6 }}>Your biggest single move: {b.biggestMove.detail.charAt(0).toLowerCase() + b.biggestMove.detail.slice(1)}, {b.biggestMove.date}.</span>}
        <div className="lead" style={{ fontSize: 13 }}><span>TOKENS TOUCHED</span><span className="dots" /><span>{int(b.tokensTouched)}</span></div>
        <div className="lead" style={{ fontSize: 13 }}><span>NFTS MINTED</span><span className="dots" /><span>{int(b.nftsMinted)}</span></div>
        <div className="lead" style={{ fontSize: 13 }}><span>LONGEST STREAK</span><span className="dots" /><span>{b.longestStreak} days</span></div>
      </div>
    );
  }
  if (step === 8)
    return (
      <div className="spot ink" style={{ alignItems: 'center', textAlign: 'center' }}>
        <span className="kicker" style={{ alignSelf: 'flex-start' }}>LINE 08 · YOUR TYPE</span>
        <div className="stamp" style={{ fontSize: 26, margin: '6px 0' }}>{d.type.name}</div>
        <span style={{ lineHeight: 1.6 }}>{d.type.blurb}</span>
        <span className="muted" style={{ fontSize: 13 }}>{d.type.facts.map((f) => `${f.label.toLowerCase()} ${f.value}`).join(' · ')}</span>
      </div>
    );
  const note = coverageNote(d);
  return (
    <div className="spot ink">
      <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800, fontSize: 16 }}><span>TOTAL LINES</span><span>{int(d.volume.total)}</span></div>
      <span style={{ textAlign: 'center', fontWeight: 800, letterSpacing: 2, marginTop: 4 }}>THANK YOU FOR TRANSACTING</span>
      <span className="muted" style={{ textAlign: 'center', fontSize: 12 }}>No signature was requested to print this.</span>
      {note && <span className="coverage" style={{ textAlign: 'center' }}>{note}</span>}
      <button type="button" className="btn-dark" style={{ marginTop: 6 }} onClick={onTear}>TEAR OFF AND SHARE</button>
    </div>
  );
}

function MoreChains({ d, shown }: { d: ReceiptData; shown: number }) {
  const rest = d.volume.byChain.slice(shown);
  if (!rest.length) return null;
  const n = rest.reduce((s, c) => s + c.count, 0);
  return <span className="muted" style={{ fontSize: 12, lineHeight: 1.5 }}>+ {rest.length} more chains, {int(n)} txs: {rest.map((c) => c.label).join(', ')}</span>;
}

function Hyper({ d }: { d: ReceiptData }) {
  const h = d.hyperliquid!;
  return (
    <div className="lead" style={{ fontSize: 13 }}>
      <span>HYPERLIQUID</span><span className="dots" />
      <span style={{ fontWeight: 700 }}>{h.trades > 0 ? `${int(h.trades)}${h.tradesCapped ? '+' : ''} trades · ${usd(h.volumeUsd)}${h.tradesCapped ? '+' : ''}` : `${int(h.transfers)} transfers`}</span>
    </div>
  );
}

function Torn({ data: d, q, onReprint }: { data: ReceiptData; q: string; onReprint: () => void }) {
  const [open, setOpen] = useState(0);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState<null | 'story' | 'wide'>(null);
  /** Phones: native share sheet with the PNG (Instagram, WhatsApp...). Desktop: plain download. */
  const saveImage = async (format: 'story' | 'wide') => {
    setSaving(format);
    try {
      const src = `/r/${encodeURIComponent(q)}/png?format=${format}`;
      const blob = await (await fetch(src)).blob();
      const file = new File([blob], `receipts-2026-${format}.png`, { type: 'image/png' });
      const nav = navigator as Navigator & { canShare?: (d: unknown) => boolean };
      if (window.matchMedia('(pointer: coarse)').matches && nav.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: 'My 2026 receipt' }).catch(() => undefined);
      } else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = file.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      }
    } finally {
      setSaving(null);
    }
  };
  const lines = useMemo(() => summaryLines(d), [d]);
  const note = coverageNote(d);
  const pageUrl = typeof window !== 'undefined' ? `${window.location.origin}/r/${encodeURIComponent(q)}` : '';
  const shareText = `My 2026 onchain, printed: ${int(d.volume.total)} txs, ${usd(d.gas.totalUsd)} in gas${d.bridges[0] ? `, top bridge ${d.bridges[0].name}` : ''}. I'm a ${d.type.name}.\n\nPrint yours:`;
  const maxChain = Math.max(1, ...d.volume.byChain.map((c) => c.count));

  const details: React.ReactNode[] = [
    d.firstTx ? (
      <>
        <span style={{ fontWeight: 800, fontSize: 16 }}>{dateLong(d.firstTx.ts)} · {timeUtc(d.firstTx.ts)}</span>
        <span>{[d.firstTx.action, d.firstTx.paid, d.firstTx.got ? `for ${d.firstTx.got}` : null].filter(Boolean).join(' ')} on {CHAIN_LABEL[d.firstTx.chain]}{d.firstTx.via ? ` via ${d.firstTx.via}` : ''}. {intoYear(d.firstTx.ts, d.period.from)}</span>
        <a className="chip sm" style={{ alignSelf: 'flex-start' }} href={d.firstTx.explorerUrl} target="_blank" rel="noreferrer">View tx {d.firstTx.hash.slice(0, 6)}…{d.firstTx.hash.slice(-4)}</a>
      </>
    ) : <span>No txs in 2026 yet.</span>,
    <>
      <span className="muted">{d.chainsActive} chains · about {d.volume.perDay.toFixed(1)} a day{d.volume.busiestDay ? ` · busiest ${d.volume.busiestDay.date}, ${d.volume.busiestDay.count} txs` : ''}</span>
      {d.volume.byChain.slice(0, 8).map((c, i) => (
        <div key={c.chain} className="bars" style={{ gridTemplateColumns: '84px minmax(0,1fr) 44px' }}>
          <span>{c.label}</span>
          <div style={{ height: 7, width: `${(c.count / maxChain) * 100}%`, minWidth: 2, background: i === 0 ? RED : INK }} />
          <span style={{ textAlign: 'right', fontWeight: 700 }}>{int(c.count)}</span>
        </div>
      ))}
      <MoreChains d={d} shown={8} />
      {d.hyperliquid && (
        <span>
          <b>Hyperliquid:</b>{' '}
          {d.hyperliquid.trades > 0
            ? `${int(d.hyperliquid.trades)}${d.hyperliquid.tradesCapped ? '+' : ''} trades, ${usd(d.hyperliquid.volumeUsd)}${d.hyperliquid.tradesCapped ? '+' : ''} volume${d.hyperliquid.topCoins[0] ? `, mostly ${d.hyperliquid.topCoins[0].coin}` : ''}.`
            : `${int(d.hyperliquid.transfers)} transfers in or out, no trades.`}
        </span>
      )}
    </>,
    <>
      {d.gas.byChain.map((g) => <div key={g.chain} className="lead"><span>{g.label}</span><span className="dots" /><span>{usd(g.usd)}</span></div>)}
      {d.gas.priciest && <span className="muted">Priciest {usd(d.gas.priciest.usd)} on {CHAIN_LABEL[d.gas.priciest.chain]} ({d.gas.priciest.date}).</span>}
    </>,
    <>
      <span className="kicker" style={{ fontSize: 11 }}>TOP 5 DAPPS · TXS</span>
      {d.dapps.map((a, i) => (
        <div key={a.name} className="rank-row" style={{ gridTemplateColumns: '20px minmax(0,1fr) 62px 36px' }}>
          <span style={{ fontWeight: 800, color: i === 0 ? RED : INK }}>{i + 1}</span><span style={{ fontWeight: 700 }}>{a.name}</span><span className="muted" style={{ fontSize: 12 }}>{a.kind}</span><span style={{ textAlign: 'right', fontWeight: 700 }}>{int(a.count)}</span>
        </div>
      ))}
      {d.otherDapps.txs > 0 && <span className="muted">+ {d.otherDapps.count} others and unnamed contracts, {int(d.otherDapps.txs)} txs</span>}
      {d.dapps.length > 0 && (
        <a className="chip sm" style={{ alignSelf: 'flex-start' }} href={wrongNameUrl(d.dapps)} target="_blank" rel="noreferrer">Wrong name? Tell us</a>
      )}
    </>,
    <>
      <span className="kicker" style={{ fontSize: 11 }}>TOP 5 BRIDGES · TRIPS · MOVED</span>
      {d.bridges.slice(0, 5).map((b, i) => (
        <div key={b.name} className="rank-row" style={{ gridTemplateColumns: '20px minmax(0,1fr) 36px 66px' }}>
          <span style={{ fontWeight: 800, color: i === 0 ? RED : INK }}>{i + 1}</span><span style={{ fontWeight: 700 }}>{b.name}</span><span style={{ textAlign: 'right' }}>{int(b.trips)}</span><span style={{ textAlign: 'right', fontWeight: 700 }}>{b.usd >= 1 ? usd(b.usd) : "-"}</span>
        </div>
      ))}
      <span className="muted">{int(d.bridgeTotals.trips)} crossings{d.favRoute ? ` · fav route ${d.favRoute.from} → ${d.favRoute.to} ×${d.favRoute.count}` : ''}</span>
    </>,
    <span>{int(d.rhythm.loudestMonth.count)} itemized txs in {d.rhythm.loudestMonth.label.toLowerCase()}. Busiest weekday {d.rhythm.busiestWeekday.toLowerCase()}, busiest hour {pad2(d.rhythm.busiestHour)}:00 UTC. {Math.round(d.rhythm.nightShare * 100)}% landed between midnight and 5am UTC.</span>,
    <>
      {d.biggests.biggestMove && <span>{d.biggests.biggestMove.detail}, {d.biggests.biggestMove.date}.</span>}
      <div className="lead"><span>TOKENS TOUCHED</span><span className="dots" /><span>{int(d.biggests.tokensTouched)}</span></div>
      <div className="lead"><span>NFTS MINTED</span><span className="dots" /><span>{int(d.biggests.nftsMinted)}</span></div>
      <div className="lead"><span>LONGEST STREAK</span><span className="dots" /><span>{d.biggests.longestStreak} days</span></div>
      <div className="lead"><span>ACTIVE DAYS</span><span className="dots" /><span>{d.biggests.activeDays}</span></div>
    </>,
    <span>{d.type.blurb} {d.type.facts.map((f) => `${f.label.toLowerCase()}: ${f.value}`).join(' · ')}.</span>
  ];

  return (
    <div className="torn">
      <div className="col">
        <header style={{ padding: '12px 4px 0', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <a href="/" className="brand"><Logo /><span>receipts</span></a>
          <button type="button" className="chip" onClick={onReprint}>Reprint</button>
        </header>
        <div style={{ margin: '0 6px' }}>
          <div className="zig-up" aria-hidden="true" />
          <article className="receipt" aria-label={`2026 receipt for ${displayName(d)}`}>
            <span style={{ fontWeight: 800, letterSpacing: 5 }}>RECEIPTS</span>
            <span className="muted" style={{ fontSize: 12, marginTop: 4 }}>{displayName(d)} · 01 JAN to {dateShort(Math.min(d.generatedAt, d.period.to - 1))} 2026</span>
            <div className="dash" style={{ margin: '12px 0 2px' }} />
            {lines.map((l, i) => (
              <div key={l.no}>
                <button type="button" className="row" aria-expanded={open === i + 1} onClick={() => setOpen(open === i + 1 ? 0 : i + 1)}>
                  <span className="muted" style={{ fontSize: 12 }}>{l.no}</span>
                  <span>{l.label}</span>
                  <span className="dots" />
                  <span className="val" style={{ color: l.accent ? RED : undefined, fontWeight: l.accent ? 800 : 700 }}>{l.value}</span>
                  <span style={{ width: 14, textAlign: 'center', fontWeight: 800 }}>{open === i + 1 ? '−' : '+'}</span>
                </button>
                {open === i + 1 && <div className="detail unfold">{details[i]}</div>}
              </div>
            ))}
            <div className="dash" style={{ margin: '2px 0 10px' }} />
            <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800 }}><span>TOTAL LINES</span><span>{int(d.volume.total)}</span></div>
            <div className="barcode" style={{ marginTop: 10 }} />
            <span className="muted" style={{ marginTop: 8, textAlign: 'center', fontSize: 11 }}>Tap a line to unfold it · nothing was signed</span>
            {note && <span className="coverage" style={{ marginTop: 6, textAlign: 'center' }}>{note}</span>}
          </article>
          <div className="zig-down" aria-hidden="true" />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <a className="btn-dark" href={`https://x.com/intent/post?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(pageUrl)}`} target="_blank" rel="noreferrer">SHARE TO X</a>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn-line" disabled={saving !== null} onClick={() => saveImage('story')}>{saving === 'story' ? 'Printing…' : 'Story PNG'}</button>
            <button type="button" className="btn-line" disabled={saving !== null} onClick={() => saveImage('wide')}>{saving === 'wide' ? 'Printing…' : 'X card PNG'}</button>
            <button type="button" className="btn-line" onClick={async () => { await navigator.clipboard.writeText(pageUrl); setCopied(true); setTimeout(() => setCopied(false), 1600); }}>{copied ? 'Copied' : 'Copy link'}</button>
          </div>
        </div>
        <div className="credit-row"><Credit /></div>
      </div>
    </div>
  );
}
