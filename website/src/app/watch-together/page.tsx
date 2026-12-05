import type { Metadata } from 'next';
import CollectionIndexView from '@/components/marketing/CollectionIndexView';
import { COLLECTIONS } from '@/content';
import { buildMetadata } from '@/lib/seo/site';

const COLLECTION = 'watch-together' as const;

export const metadata: Metadata = buildMetadata({
  title: COLLECTIONS[COLLECTION].metaTitle,
  description: COLLECTIONS[COLLECTION].description,
  path: `/${COLLECTION}`,
});

export default function Page() {
  return <CollectionIndexView id={COLLECTION} />;
}
