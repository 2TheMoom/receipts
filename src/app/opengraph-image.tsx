import { ImageResponse } from 'next/og';
import { BRAND as C, loadFonts } from '@/lib/fonts.ts';

export const runtime = 'nodejs';
export const alt = 'receipts: your 2026 onchain year, printed as a receipt';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

const host = () => {
  try {
    return new URL(process.env.NEXT_PUBLIC_SITE_URL ?? '').host || 'receipts.olumi.xyz';
  } catch {
    return 'receipts.olumi.xyz';
  }
};

/** Link preview for the homepage (shared on X, Telegram, Discord...). */
export default async function OgImage() {
  const lines = ['FIRST TX', 'TXS SIGNED', 'GAS PAID', 'TOP DAPP', 'TOP BRIDGE', 'YOUR TYPE'];
  return new ImageResponse(
    (
      <div style={{ width: 1200, height: 630, background: C.counter, display: 'flex', padding: '64px 72px', fontFamily: 'JetBrains Mono', color: C.ink, gap: 56 }}>
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, justifyContent: 'center', gap: 22 }}>
          <span style={{ fontSize: 22, letterSpacing: 6, color: C.muted }}>ONCHAIN YEAR IN REVIEW · 2026</span>
          <span style={{ fontSize: 62, fontWeight: 800, lineHeight: 1.08 }}>Every wallet leaves a paper trail.</span>
          <span style={{ fontSize: 26, color: '#3E3C38' }}>38 EVM chains, Hyperliquid and Solana. Read-only, nothing to sign.</span>
          <div style={{ display: 'flex', marginTop: 14 }}>
            <span style={{ fontSize: 24, fontWeight: 800, background: C.ink, color: C.paper, padding: '12px 22px', borderRadius: 8 }}>{host()}</span>
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', width: 380, transform: 'rotate(2deg)' }}>
          <div style={{ display: 'flex', height: 70, background: C.printer, borderRadius: '16px 16px 6px 6px', alignItems: 'center', justifyContent: 'space-between', padding: '0 22px' }}>
            <span style={{ color: '#BDB9B0', fontSize: 15, letterSpacing: 3 }}>RECEIPTS · 2026</span>
            <div style={{ width: 12, height: 12, borderRadius: 6, background: '#E8A23A' }} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', margin: '-4px 20px 0', background: C.paper, padding: '26px 26px 22px', gap: 16, fontSize: 19 }}>
            <span style={{ fontWeight: 800, letterSpacing: 8, alignSelf: 'center', fontSize: 20 }}>RECEIPTS</span>
            <div style={{ display: 'flex', borderTop: `3px dashed ${C.ink}` }} />
            {lines.map((l) => (
              <div key={l} style={{ display: 'flex', alignItems: 'flex-end', gap: 10 }}>
                <span>{l}</span>
                <div style={{ display: 'flex', flex: 1, borderBottom: '3px dashed #A8A49B', marginBottom: 5 }} />
                <span style={{ color: C.muted, fontWeight: 700 }}>?</span>
              </div>
            ))}
            <span style={{ alignSelf: 'center', color: C.red, fontWeight: 800, fontSize: 15, letterSpacing: 3, marginTop: 4 }}>INSERT AN ADDRESS TO PRINT</span>
          </div>
        </div>
      </div>
    ),
    { ...size, fonts: await loadFonts() }
  );
}
