import type { Metadata, Viewport } from 'next';
import { JetBrains_Mono } from 'next/font/google';
import './globals.css';

const mono = JetBrains_Mono({ subsets: ['latin'], weight: ['400', '700', '800'], variable: '--font-mono' });
const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://receipts.olumi.xyz';
const DESCRIPTION = 'Paste an ENS, Basename, .sol name or address and print your 2026 onchain year as a receipt. 38 EVM chains, Hyperliquid and Solana. Read-only: no wallet connect, no signature.';

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: { default: 'receipts · your 2026 onchain, printed', template: '%s · receipts' },
  description: DESCRIPTION,
  applicationName: 'receipts',
  authors: [{ name: 'Abu Olumi', url: 'https://x.com/Olumi441' }],
  creator: 'Abu Olumi',
  openGraph: { type: 'website', siteName: 'receipts', url: SITE, title: 'receipts · your 2026 onchain, printed', description: DESCRIPTION },
  twitter: { card: 'summary_large_image', creator: '@Olumi441', title: 'receipts · your 2026 onchain, printed', description: DESCRIPTION },
  alternates: { canonical: '/' }
};
export const viewport: Viewport = { themeColor: '#e9e6df', width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={mono.variable}>
      <body>{children}</body>
    </html>
  );
}
