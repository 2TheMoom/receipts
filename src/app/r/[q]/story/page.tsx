import { buildReceipt } from '@/lib/build.ts';
import { displayName, summaryLines } from '@/lib/format.ts';
import { Logo } from '../../../Logo';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/** 9:16 story card (540×960, export at 2x = 1080×1920). Safe zones: nothing key in the top 84px or bottom ~200px. */
export default async function Story({ params }: { params: Promise<{ q: string }> }) {
  const q = decodeURIComponent((await params).q);
  const d = await buildReceipt(q);
  const lines = summaryLines(d).filter((l) => l.no !== '08');
  return (
    <div className="card-page">
      <div style={{ width: 540, height: 960, maxWidth: '100%', padding: '84px 40px 0', background: 'var(--counter)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 26, boxShadow: '0 0 0 1px #cfcbc1' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Logo />
          <span style={{ fontWeight: 800, fontSize: 18 }}>receipts</span>
          <span className="muted" style={{ fontSize: 13, letterSpacing: 2 }}>· MY 2026 ONCHAIN</span>
        </div>
        <div style={{ width: 420, maxWidth: '100%', transform: 'rotate(-1.5deg)' }}>
          <div className="zig-up" />
          <div style={{ background: 'var(--paper)', padding: '26px 28px 22px', display: 'flex', flexDirection: 'column', gap: 12, fontSize: 15 }}>
            <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontWeight: 800, fontSize: 16, letterSpacing: 8 }}>RECEIPTS</span>
              <span style={{ fontWeight: 800, fontSize: 30, lineHeight: 1.15, wordBreak: 'break-all' }}>{displayName(d)}</span>
              <span className="muted" style={{ fontSize: 13 }}>01 JAN to 31 DEC 2026</span>
            </div>
            <div className="dash" style={{ margin: '4px 0' }} />
            {lines.map((l) => (
              <div className="lead" key={l.no}><span>{l.label}</span><span className="dots" /><span style={{ fontWeight: 700 }}>{l.value}</span></div>
            ))}
            <div className="dash" style={{ margin: '4px 0' }} />
            <div className="stamp" style={{ alignSelf: 'center', fontSize: 26, margin: '6px 0' }}>{d.type.name}</div>
            <div className="barcode" style={{ marginTop: 6, height: 40 }} />
          </div>
          <div className="zig-down" />
        </div>
        <span style={{ fontSize: 15, color: 'var(--soft)' }}>print yours at receipts</span>
      </div>
    </div>
  );
}
