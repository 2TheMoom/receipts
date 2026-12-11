import { fileURLToPath } from 'node:url';

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Pin the project root (another lockfile exists higher up on this machine).
  outputFileTracingRoot: fileURLToPath(new URL('.', import.meta.url)),
  // The PNG route reads these font files from disk at runtime: ship them with that function.
  outputFileTracingIncludes: {
    '/r/[q]/png': ['./node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-*-normal.woff'],
    '/opengraph-image': ['./node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-*-normal.woff'],
    '/twitter-image': ['./node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-*-normal.woff']
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' }
        ]
      }
    ];
  }
};
export default nextConfig;
