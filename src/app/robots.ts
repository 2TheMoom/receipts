import type { MetadataRoute } from 'next';

const base = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://receipts.olumi.xyz';

/**
 * Link-preview bots (X, Meta, Discord, Telegram, Slack, LinkedIn, WhatsApp) may read receipt pages and their
 * card images, or shared links show no preview. Search crawlers stay out of /r/ (every crawl could start a scan).
 * A bot uses the most specific group that names it, so the preview bots get the first group.
 */
const PREVIEW_BOTS = ['Twitterbot', 'facebookexternalhit', 'Facebot', 'Discordbot', 'TelegramBot', 'Slackbot-LinkExpanding', 'Slackbot', 'LinkedInBot', 'WhatsApp'];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: PREVIEW_BOTS, allow: ['/', '/r/'], disallow: ['/api/'] },
      { userAgent: '*', allow: '/', disallow: ['/api/', '/r/'] }
    ],
    sitemap: `${base}/sitemap.xml`
  };
}
