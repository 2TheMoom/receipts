import type { MetadataRoute } from 'next';

const base = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://receipts.olumi.xyz';

/** The homepage is indexable; personal receipts, images and the API are not crawled (each crawl would cost a scan). */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: '*', allow: '/', disallow: ['/api/', '/r/'] }],
    sitemap: `${base}/sitemap.xml`
  };
}
