import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import ContentPageView from '@/components/marketing/ContentPageView';
import { getCollectionPages, getPage, pagePath } from '@/content';
import { buildMetadata } from '@/lib/seo/site';

// Pages in this section are written in src/content - see the README there.
const COLLECTION = 'watch-together' as const;

type Props = { params: Promise<{ slug: string }> };

// Every page is known at build time, so each is plain static HTML and an
// unknown slug is a real 404 rather than a rendered-on-demand empty page.
export const dynamicParams = false;

export function generateStaticParams() {
  return getCollectionPages(COLLECTION).map((page) => ({ slug: page.slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const page = getPage(COLLECTION, slug);
  if (!page) return {};
  return buildMetadata({
    title: page.metaTitle,
    description: page.description,
    path: pagePath(page),
    type: 'article',
    updated: page.updated,
  });
}

export default async function Page({ params }: Props) {
  const { slug } = await params;
  const page = getPage(COLLECTION, slug);
  if (!page) notFound();
  return <ContentPageView page={page} />;
}
