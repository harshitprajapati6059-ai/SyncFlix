import type { Metadata } from 'next';

/**
 * The one place the site's public identity is written down.
 *
 * Canonical URLs, the sitemap, robots.txt, Open Graph tags and every JSON-LD
 * block are built from these, so moving to a custom domain is one environment
 * variable (NEXT_PUBLIC_SITE_URL) and nothing else.
 */
export const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL || 'https://syncflix.netlify.app'
).replace(/\/+$/, '');

export const SITE_NAME = 'SyncFlix';

export const SITE_TAGLINE = 'Watch together, perfectly in sync';

/** The sentence an answer engine should be able to lift whole. */
export const SITE_DESCRIPTION =
  'SyncFlix is a free watch party app that keeps Netflix, YouTube, Prime Video and your own video files in sync for everyone in a room, with built-in chat and video calls. No account needed.';

export const OG_IMAGE = { url: '/opengraph-image', width: 1200, height: 630 };

export function absoluteUrl(path = '/'): string {
  return `${SITE_URL}${path.startsWith('/') ? path : `/${path}`}`;
}

interface PageMeta {
  /** Without the brand - the root layout's template appends " | SyncFlix". */
  title: string;
  description: string;
  /** Site-relative, leading slash. Becomes the canonical URL. */
  path: string;
  type?: 'website' | 'article';
  /** ISO date; emitted as article:modified_time. */
  updated?: string;
}

/**
 * Metadata for an indexable page: canonical URL plus matching Open Graph and
 * Twitter cards. Every marketing page goes through this so none of them can
 * ship without a canonical or with a card that disagrees with its title.
 */
export function buildMetadata({
  title,
  description,
  path,
  type = 'website',
  updated,
}: PageMeta): Metadata {
  const fullTitle = `${title} | ${SITE_NAME}`;
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: {
      title: fullTitle,
      description,
      url: path,
      siteName: SITE_NAME,
      locale: 'en_US',
      type,
      ...(type === 'article' && updated ? { modifiedTime: updated } : {}),
      images: [{ ...OG_IMAGE, alt: `${SITE_NAME} - ${SITE_TAGLINE}` }],
    },
    twitter: {
      card: 'summary_large_image',
      title: fullTitle,
      description,
      images: [OG_IMAGE.url],
    },
  };
}

/** For app screens that should never appear in search results. */
export const NO_INDEX: Metadata['robots'] = { index: false, follow: false };
