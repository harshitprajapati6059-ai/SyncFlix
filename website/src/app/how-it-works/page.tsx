import type { Metadata } from 'next';
import { StandalonePageView } from '@/components/marketing/ContentPageView';
import { HOW_IT_WORKS } from '@/content/how-it-works';
import { buildMetadata } from '@/lib/seo/site';

const PATH = '/how-it-works';

export const metadata: Metadata = buildMetadata({
  title: HOW_IT_WORKS.metaTitle,
  description: HOW_IT_WORKS.description,
  path: PATH,
  type: 'article',
  updated: HOW_IT_WORKS.updated,
});

export default function HowItWorksPage() {
  return <StandalonePageView page={HOW_IT_WORKS} path={PATH} />;
}
