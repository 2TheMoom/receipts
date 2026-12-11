import type { MetadataRoute } from 'next';

const base = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://receipts.olumi.xyz';

export default function sitemap(): MetadataRoute.Sitemap {
  return [{ url: base, changeFrequency: 'weekly', priority: 1 }];
}
