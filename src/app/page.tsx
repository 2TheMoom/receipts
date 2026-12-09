import { Logo } from './Logo';
import { InsertForm } from './InsertForm';
import { Credit } from './Credit';

export default function Landing() {
  return (
    <div className="landing">
      <header className="wrap top-bar">
        <a href="/" className="brand"><Logo size={30} /><span style={{ fontSize: 20 }}>receipts</span></a>
        <nav>
          <a className="chip" href="#items">Line items</a>
          <a className="chip" href="#how">How it works</a>
        </nav>
      </header>

      <section className="wrap hero">
        <p className="kicker" style={{ margin: '0 0 18px', letterSpacing: 4 }}>ONCHAIN YEAR IN REVIEW · 2026</p>
        <h1>Every wallet leaves a paper trail.</h1>
        <p style={{ margin: '0 0 40px', fontSize: 19, color: 'var(--soft)' }}>Print yours for 2026.</p>
        <div className="printer-box">
          <div className="printer-head">
            <span>RECEIPTS · MODEL 2026</span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span className="led" />READY</span>
          </div>
          <InsertForm />
          <div className="slot" style={{ margin: '6px 24px 0' }} />
        </div>
        <div className="tongue">
          <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontWeight: 800, fontSize: 18, letterSpacing: 6 }}>RECEIPTS</span>
            <span className="muted" style={{ fontSize: 12 }}>8 line items · 38 networks · 01 JAN to 31 DEC 2026</span>
          </div>
          <div className="dash" />
          {['FIRST TX', 'TXS SIGNED', 'GAS PAID', 'TOP DAPP', 'TOP BRIDGE'].map((l) => (
            <div className="lead" key={l}><span>{l}</span><span className="dots" /><span className="muted">?</span></div>
          ))}
          <span style={{ textAlign: 'center', fontSize: 12, letterSpacing: 3, color: 'var(--red)', fontWeight: 700 }}>INSERT AN ADDRESS TO PRINT</span>
        </div>
        <p className="muted" style={{ margin: '36px 0 0', fontSize: 14 }}>Read-only. No wallet connect, no signature, no approval. Ever.</p>
      </section>

      <section id="items" className="items">
        <div className="inner">
          <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 10 }}>
            <span className="kicker" style={{ letterSpacing: 4 }}>WHAT GETS PRINTED</span>
            <h2 style={{ margin: 0, fontWeight: 800, fontSize: 32 }}>Eight line items</h2>
          </div>
          {[
            ['01 FIRST TX OF 2026', 'to the second'],
            ['02 VOLUME', 'by chain'],
            ['03 GAS', 'in dollars'],
            ['04 TOP 5 DAPPS', 'by txs'],
            ['05 TOP 5 BRIDGES', 'by trips'],
            ['06 RHYTHM', 'month, day, hour'],
            ['07 BIGGESTS', 'largest moves'],
            ['08 YOUR TYPE', '1 of 8']
          ].map(([a, b]) => (
            <div className="lead" key={a}><span style={{ fontWeight: 700 }}>{a}</span><span className="dots" /><span className="muted">{b}</span></div>
          ))}
          <div style={{ borderTop: '2px solid var(--ink)', paddingTop: 14, display: 'flex', justifyContent: 'space-between', fontWeight: 800 }}>
            <span>TOTAL</span><span>FREE</span>
          </div>
        </div>
      </section>

      <section id="how" className="wrap how">
        <h2 style={{ margin: 0, fontWeight: 800, fontSize: 32 }}>How it works</h2>
        <div className="how-grid">
          {[
            ['> insert', "Paste an ENS, Basename or 0x address. Yours or a friend's: chain data is public."],
            ['> read', 'We check 38 EVM networks (Ethereum, Base, Arbitrum, BNB, Monad, Plume, Arc and more), Hyperliquid and Solana, priced at the time.'],
            ['> print', 'Watch it print line by line, tear it off, and share it. Every line links to its tx.']
          ].map(([h, p]) => (
            <div key={h} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <span style={{ fontWeight: 800 }}>{h}</span>
              <span style={{ lineHeight: 1.7, color: 'var(--soft)' }}>{p}</span>
            </div>
          ))}
        </div>
        <div className="heads-up">
          <span style={{ fontWeight: 800, color: 'var(--amber)' }}>HEADS UP</span>
          <span style={{ flex: '1 1 420px', lineHeight: 1.7 }}>Receipts never asks you to connect a wallet, sign a message or approve a token. A wrapped site that does is not us.</span>
        </div>
      </section>

      <footer className="footer">
        <div className="wrap" style={{ alignItems: 'center' }}>
          <Credit />
          <span>Public onchain data only · Not financial or tax advice</span>
          <span>Data: Etherscan, Alchemy, Blockscout, Coinbase, Hyperliquid, DefiLlama, Sourcify</span>
        </div>
      </footer>
    </div>
  );
}
