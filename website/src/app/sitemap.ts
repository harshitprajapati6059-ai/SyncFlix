import type { MetadataRoute } from 'next';
import { ALL_PAGES, COLLECTION_ORDER, getCollectionPages, pagePath } from '@/content';
import { FAQ_UPDATED } from '@/content/faq';
import { HOW_IT_WORKS } from '@/content/how-it-works';
import { absoluteUrl } from '@/lib/seo/site';

/**
 * /sitemap.xml - built from the content registry, so a new page is listed the
 * moment it is added. lastModified is each page's own `updated` date rather
 * than the build time: a date that changes on every deploy teaches crawlers to
 * ignore it.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const newest = ALL_PAGES.reduce((max, p) => (p.updated > max ? p.updated : max), FAQ_UPDATED);

  return [
    { url: absoluteUrl('/'), lastModified: newest, changeFrequency: 'weekly', priority: 1 },
    {
      url: absoluteUrl('/how-it-works'),
      lastModified: HOW_IT_WORKS.updated,
      changeFrequency: 'monthly',
      priority: 0.8,
    },
    {
      url: absoluteUrl('/faq'),
      lastModified: FAQ_UPDATED,
      changeFrequency: 'monthly',
      priority: 0.8,
    },
    ...COLLECTION_ORDER.flatMap((id) => {
      const pages = getCollectionPages(id);
      const hubDate = pages.reduce((max, p) => (p.updated > max ? p.updated : max), '');
      return [
        {
          url: absoluteUrl(`/${id}`),
          lastModified: hubDate || newest,
          changeFrequency: 'monthly' as const,
          priority: 0.7,
        },
        ...pages.map((page) => ({
          url: absoluteUrl(pagePath(page)),
          lastModified: page.updated,
          changeFrequency: 'monthly' as const,
          priority: id === 'watch-together' ? 0.9 : 0.8,
        })),
      ];
    }),
    { url: absoluteUrl('/start'), changeFrequency: 'yearly', priority: 0.5 },
  ];
}
