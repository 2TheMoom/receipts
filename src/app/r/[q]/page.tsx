import type { Metadata } from 'next';
import { Experience } from './Experience';

export async function generateMetadata({ params }: { params: Promise<{ q: string }> }): Promise<Metadata> {
  const q = decodeURIComponent((await params).q);
  return { title: `${q} · 2026 receipt`, description: `${q}'s 2026 onchain year, printed as a receipt.` };
}

export default async function Page({ params }: { params: Promise<{ q: string }> }) {
  const q = decodeURIComponent((await params).q);
  return <Experience q={q} />;
}
