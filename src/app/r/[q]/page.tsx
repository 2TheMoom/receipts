import type { Metadata } from 'next';
import { Experience } from './Experience';

export async function generateMetadata({ params }: { params: Promise<{ q: string }> }): Promise<Metadata> {
  const q = decodeURIComponent((await params).q);
  const image = `/r/${encodeURIComponent(q)}/png?format=wide`;
  return {
    title: `${q} · 2026 receipt`,
    description: `${q}'s 2026 onchain year, printed as a receipt.`,
    openGraph: { images: [{ url: image, width: 1200, height: 675 }] },
    twitter: { card: 'summary_large_image', images: [image] }
  };
}

export default async function Page({ params }: { params: Promise<{ q: string }> }) {
  const q = decodeURIComponent((await params).q);
  return <Experience q={q} />;
}
