/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // The PNG route reads these font files from disk at runtime: ship them with that function.
  outputFileTracingIncludes: {
    '/r/[q]/png': ['./node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-*-normal.woff']
  }
};
export default nextConfig;
