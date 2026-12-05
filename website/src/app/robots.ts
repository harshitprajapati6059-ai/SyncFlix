import type { MetadataRoute } from 'next';
import { SITE_URL } from '@/lib/seo/site';

/**
 * /robots.txt
 *
 * Open to every crawler, AI assistants' crawlers included - being read by them
 * is the point of the content pages. Only the API is fenced off. App screens
 * (rooms, join links, admin) are deliberately NOT disallowed here: they carry a
 * noindex tag instead, and a crawler has to be allowed to fetch a page to see
 * that tag. Disallowing them would leave their URLs indexable from links.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: '*', allow: '/', disallow: ['/api/'] }],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
