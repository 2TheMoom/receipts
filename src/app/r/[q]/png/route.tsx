import fs from 'node:fs/promises';
import path from 'node:path';
import { ImageResponse } from 'next/og';
import { lastPrintedReceipt } from '@/lib/build.ts';
import { dateShort, displayName, summaryLines } from '@/lib/format.ts';

export const runtime = 'nodejs';
const HOST = (() => { try { return new URL(process.env.NEXT_PUBLIC_SITE_URL ?? '').host || 'receipts.olumi.xyz'; } catch { return 'receipts.olumi.xyz'; } })();
export const maxDuration = 300;

const C = { counter: '#E9E6DF', paper: '#FFFEFA', ink: '#1B1B19', muted: '#5C5A55', red: '#B3261E', dots: '#A8A49B' };
const fontDir = path.join(process.cwd(), 'node_modules', '@fontsource', 'jetbrains-mono', 'files');
let fonts: Promise<{ name: string; data: Buffer; weight: 400 | 700 | 800; style: 'normal' }[]> | null = null;
const loadFonts = () =>
  (fonts ??= Promise.all(
    ([400, 700, 800] as const).map(async (weight) => ({ name: 'JetBrains Mono', data: await fs.readFile(path.join(fontDir, `jetbrains-mono-latin-${weight}-normal.woff`)), weight, style: 'normal' as const }))
  ));

/** Torn paper edge as an SVG strip (Satori has no repeating gradients). */
function Zig({ width, flip }: { width: number; flip?: boolean }) {
  const n = Math.ceil(width / 16);
  const pts = Array.from({ length: n + 1 }, (_, i) => `${i * 16},${flip ? 0 : 12} ${i * 16 + 8},${flip ? 12 : 0}`).join(' ');
  const poly = flip ? `0,0 ${pts} ${width},0` : `0,12 ${pts} ${width},12`;
  return (
    <svg width={width} height={12} viewBox={`0 0 ${width} 12`} style={{ display: 'flex' }}>
      <polygon points={poly} fill={C.paper} />
    </svg>
  );
}

function Barcode({ width, height }: { width: number; height: number }) {
  const bars: number[] = [];
  let seed = 7;
  for (let x = 0; x < width; ) {
    seed = (seed * 9301 + 49297) % 233280;
    const w = 2 + (seed % 4);
    bars.push(w);
    x += w * 2;
  }
  return (
    <div style={{ display: 'flex', width, height, gap: 0 }}>
      {bars.map((w, i) => (
        <div key={i} style={{ width: w, height, background: C.ink, marginRight: w }} />
      ))}
    </div>
  );
}

/** Double-ruled rubber stamp (Satori has no "double" border style). */
function Stamp({ text, size }: { text: string; size: number }) {
  const w = Math.max(2, Math.round(size / 18));
  return (
    <div style={{ display: 'flex', transform: 'rotate(-3deg)', border: `${w}px solid ${C.red}`, padding: w + 1 }}>
      <div style={{ display: 'flex', border: `${w}px solid ${C.red}`, color: C.red, padding: `${size * 0.3}px ${size * 0.55}px`, fontWeight: 800, fontSize: size, letterSpacing: size / 14 }}>{text}</div>
    </div>
  );
}

function Lead({ label, value, size, accent }: { label: string; value: string; size: number; accent?: boolean }) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, fontSize: size }}>
      <span>{label}</span>
      <div style={{ display: 'flex', flex: 1, borderBottom: `3px dashed ${C.dots}`, marginBottom: size * 0.28 }} />
      <span style={{ fontWeight: 700, color: accent ? C.red : C.ink }}>{value}</span>
    </div>
  );
}

/** Card for an address that hasn't been printed yet: the receipt with "?" values and the wallet's name. */
async function invitationCard(label: string, format: 'story' | 'wide') {
  const W = format === 'wide' ? 1200 : 1080;
  const H = format === 'wide' ? 675 : 1920;
  const rows = ['FIRST TX', 'TXS SIGNED', 'GAS PAID', 'TOP DAPP', 'TOP BRIDGE', 'YOUR TYPE'];
  const s = format === 'wide' ? 1 : 1.6;
  return new ImageResponse(
    (
      <div style={{ width: W, height: H, background: C.counter, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', fontFamily: 'JetBrains Mono', color: C.ink, gap: 26 * s }}>
        <span style={{ fontSize: 22 * s, letterSpacing: 4, color: C.muted }}>MY 2026 ONCHAIN</span>
        <div style={{ display: 'flex', flexDirection: 'column', width: 460 * s }}>
          <Zig width={460 * s} />
          <div style={{ display: 'flex', flexDirection: 'column', background: C.paper, padding: `${26 * s}px ${30 * s}px`, gap: 14 * s, fontSize: 18 * s }}>
            <span style={{ fontWeight: 800, letterSpacing: 8, alignSelf: 'center', fontSize: 18 * s }}>RECEIPTS</span>
            <span style={{ fontWeight: 800, alignSelf: 'center', fontSize: (label.length > 16 ? 24 : 32) * s }}>{label}</span>
            <div style={{ display: 'flex', borderTop: `3px dashed ${C.ink}` }} />
            {rows.map((r) => <Lead key={r} label={r} value="?" size={18 * s} />)}
          </div>
          <Zig width={460 * s} flip />
        </div>
        <span style={{ fontSize: 20 * s, color: '#3E3C38' }}>print it at {HOST}</span>
      </div>
    ),
    { width: W, height: H, fonts: await loadFonts(), headers: { 'cache-control': 'public, max-age=300, s-maxage=300' } }
  );
}

export async function GET(req: Request, { params }: { params: Promise<{ q: string }> }) {
  const q = decodeURIComponent((await params).q);
  if (!q || q.length > 120) return new Response('Enter an ENS name, a Basename, a .sol name or an address.', { status: 400 });
  const url = new URL(req.url);
  const format = url.searchParams.get('format') === 'wide' ? 'wide' : 'story';
  const download = url.searchParams.get('download') === '1';
  // Cards never start a scan: they use the last printed receipt (any age), so link-preview bots get an answer
  // in milliseconds. An address nobody has printed yet gets an invitation card instead.
  let found;
  try {
    found = await lastPrintedReceipt(q);
  } catch {
    return new Response('Could not read this name or address.', { status: 400 });
  }
  if (!found.data) return invitationCard(found.label, format);
  // The card font is Latin-only; next/og fails fetching others (USDT0's symbol is "USD₮0").
  const d: typeof found.data = JSON.parse(JSON.stringify(found.data).replace(/₮/g, 'T'));
  const lines = summaryLines(d).filter((l) => l.no !== '08');
  const who = displayName(d);
  const headers = {
    // s-maxage: Vercel's edge serves repeat fetches (X/Discord preview bots) instantly instead of re-rendering.
    'cache-control': 'public, max-age=3600, s-maxage=21600, stale-while-revalidate=86400',
    ...(download ? { 'content-disposition': `attachment; filename="receipts-2026-${who.replace(/[^a-z0-9.-]/gi, '_')}-${format}.png"` } : {})
  };

  // Receipts printed before the year ends cover up to the day they were printed.
  const upTo = dateShort(Math.min(d.generatedAt, d.period.to - 1));
  if (format === 'story') {
    const W = 1080, P = 780;
    return new ImageResponse(
      (
        <div style={{ width: W, height: 1920, background: C.counter, display: 'flex', flexDirection: 'column', alignItems: 'center', paddingTop: 190, fontFamily: 'JetBrains Mono', color: C.ink }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, fontSize: 34 }}>
            <span style={{ fontWeight: 800 }}>receipts</span>
            <span style={{ color: C.muted, fontSize: 26, letterSpacing: 4 }}>· MY 2026 ONCHAIN</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', width: P, marginTop: 52, transform: 'rotate(-1.5deg)' }}>
            <Zig width={P} />
            <div style={{ display: 'flex', flexDirection: 'column', background: C.paper, padding: '52px 56px 48px', gap: 26 }}>
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
                <span style={{ fontWeight: 800, fontSize: 30, letterSpacing: 16 }}>RECEIPTS</span>
                <span style={{ fontWeight: 800, fontSize: who.length > 16 ? 44 : 60 }}>{who}</span>
                <span style={{ fontSize: 26, color: C.muted }}>01 JAN to {upTo} 2026 · {d.chainsActive} chains</span>
              </div>
              <div style={{ display: 'flex', borderTop: `4px dashed ${C.ink}` }} />
              {lines.map((l) => <Lead key={l.no} label={l.label} value={l.value} size={30} />)}
              <div style={{ display: 'flex', borderTop: `4px dashed ${C.ink}` }} />
              <div style={{ display: 'flex', justifyContent: 'center', padding: '10px 0' }}>
                <Stamp text={d.type.name} size={54} />
              </div>
              <Barcode width={P - 112} height={72} />
            </div>
            <Zig width={P} flip />
          </div>
          <span style={{ marginTop: 48, fontSize: 30, color: '#3E3C38' }}>print yours at {HOST}</span>
        </div>
      ),
      { width: W, height: 1920, fonts: await loadFonts(), headers }
    );
  }

  const W = 1200, H = 675, P = 1040;
  return new ImageResponse(
    (
      <div style={{ width: W, height: H, background: C.counter, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'JetBrains Mono', color: C.ink }}>
        <div style={{ display: 'flex', flexDirection: 'column', width: P }}>
          <Zig width={P} />
          <div style={{ display: 'flex', flexDirection: 'column', background: C.paper, padding: '36px 44px 30px', gap: 24, height: 500 }}>
            <div style={{ display: 'flex', flex: 1, gap: 40 }}>
              <div style={{ display: 'flex', flexDirection: 'column', width: 380, gap: 10 }}>
                <span style={{ fontWeight: 800, fontSize: 20, letterSpacing: 8 }}>RECEIPTS</span>
                <span style={{ fontSize: 15, letterSpacing: 2, color: C.muted }}>MY 2026 ONCHAIN</span>
                <span style={{ marginTop: 22, fontWeight: 800, fontSize: who.length > 14 ? 30 : 40 }}>{who}</span>
                <span style={{ fontSize: 15, color: C.muted }}>{d.chainsActive} chains · 01 JAN to {upTo} 2026</span>
                <div style={{ display: 'flex', flex: 1 }} />
                <div style={{ display: 'flex' }}>
                  <Stamp text={d.type.name} size={28} />
                </div>
              </div>
              <div style={{ display: 'flex', borderLeft: `3px dashed ${C.ink}` }} />
              <div style={{ display: 'flex', flexDirection: 'column', flex: 1, justifyContent: 'center', gap: 14 }}>
                {lines.map((l) => <Lead key={l.no} label={l.label} value={l.value} size={18} />)}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 28 }}>
              <Barcode width={600} height={40} />
              <span style={{ fontSize: 15, color: '#3E3C38', whiteSpace: 'nowrap' }}>print yours at {HOST}</span>
            </div>
          </div>
          <Zig width={P} flip />
        </div>
      </div>
    ),
    { width: W, height: H, fonts: await loadFonts(), headers }
  );
}
