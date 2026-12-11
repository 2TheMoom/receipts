import { ImageResponse } from 'next/og';

export const size = { width: 180, height: 180 };
export const contentType = 'image/png';

/** Home-screen icon: the receipt printer, paper coming out of the slot. */
export default function AppleIcon() {
  return new ImageResponse(
    (
      <div style={{ width: 180, height: 180, background: '#E9E6DF', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ width: 132, height: 56, background: '#1B1B19', borderRadius: 14, display: 'flex', justifyContent: 'flex-end', padding: 12 }}>
          <div style={{ width: 12, height: 12, borderRadius: 6, background: '#E8A23A' }} />
        </div>
        <div style={{ width: 84, height: 78, marginTop: -16, background: '#FFFEFA', border: '6px solid #1B1B19', display: 'flex', flexDirection: 'column', padding: '16px 12px', gap: 10 }}>
          <div style={{ height: 7, width: 48, background: '#1B1B19', borderRadius: 4 }} />
          <div style={{ height: 7, width: 30, background: '#1B1B19', borderRadius: 4 }} />
        </div>
      </div>
    ),
    size
  );
}
