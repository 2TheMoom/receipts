import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'receipts · your 2026 onchain, printed',
    short_name: 'receipts',
    description: 'Your 2026 onchain year as a receipt. Read-only: no wallet connect, no signature.',
    start_url: '/',
    display: 'standalone',
    background_color: '#E9E6DF',
    theme_color: '#E9E6DF',
    icons: [
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' },
      { src: '/apple-icon', sizes: '180x180', type: 'image/png' }
    ]
  };
}
