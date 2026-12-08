import type { Metadata, Viewport } from 'next';
import { JetBrains_Mono } from 'next/font/google';
import './globals.css';

const mono = JetBrains_Mono({ subsets: ['latin'], weight: ['400', '700', '800'], variable: '--font-mono' });

export const metadata: Metadata = {
  title: 'receipts · your 2026 onchain, printed',
  description: 'Paste an ENS, Basename or address. Get your 2026 onchain year as a receipt. Read-only: no wallet connect, no signature.'
};
export const viewport: Viewport = { themeColor: '#e9e6df', width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={mono.variable}>
      <body>{children}</body>
    </html>
  );
}
