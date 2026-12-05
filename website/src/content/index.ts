import type { Collection, CollectionId, ContentPage } from './types';
import { FEATURES } from './features';
import { PLATFORMS } from './platforms';
import { SOLUTIONS } from './solutions';
import { GUIDES } from './guides';

/**
 * The content registry: every marketing page the site publishes.
 *
 * Routes, the sitemap, llms.txt and "related" links all read from here, so a
 * page added to one of the arrays is published, linked and listed everywhere
 * without touching anything else. Server-side only - do not import this from a
 * client component (use ./nav for link lists).
 */

export const COLLECTIONS: Record<CollectionId, Collection> = {
  features: {
    id: 'features',
    label: 'Features',
    metaTitle: 'SyncFlix Features: Sync, Video Calls, Chat and More',
    description:
      'Everything in a SyncFlix watch party: real-time sync, video calls, chat, watch mode sidebar, BRB pause, an AI co-watcher and local file streaming.',
    h1: 'Everything a watch party needs',
    intro:
      'SyncFlix keeps playback in sync and puts the conversation next to the video. Each feature below has its own page explaining what it does and how it works.',
  },
  'watch-together': {
    id: 'watch-together',
    label: 'Platforms',
    metaTitle: 'Watch Together Online: Netflix, YouTube and Prime Video',
    description:
      'Watch Netflix, YouTube and Prime Video together online with SyncFlix. Pick a platform to see how to start a synced watch party in a minute.',
    h1: 'Watch together on the platforms you already use',
    intro:
      'SyncFlix syncs the player on each streaming service, so everyone watches from their own account at full quality. Choose a platform to see exactly how to set it up.',
  },
  solutions: {
    id: 'solutions',
    label: 'Solutions',
    metaTitle: 'Watch Party Problems SyncFlix Solves',
    description:
      'The problems that ruin watching together online, from drifting playback to black-screen screen shares, and how SyncFlix solves each one.',
    h1: 'The problems SyncFlix solves',
    intro:
      'Watching together online usually goes wrong in the same few ways. Each page below explains why one of them happens and how to fix it.',
  },
  guides: {
    id: 'guides',
    label: 'Guides',
    metaTitle: 'SyncFlix Guides: Set Up and Troubleshoot Watch Parties',
    description:
      'Step-by-step SyncFlix guides: host a watch party, install the browser extension, and fix playback that is out of sync.',
    h1: 'Guides',
    intro:
      'Short, step-by-step instructions for getting a watch party running and keeping it running.',
  },
};

export const COLLECTION_ORDER: CollectionId[] = [
  'watch-together',
  'features',
  'solutions',
  'guides',
];

export const ALL_PAGES: ContentPage[] = [...PLATFORMS, ...FEATURES, ...SOLUTIONS, ...GUIDES];

export function pagePath(page: Pick<ContentPage, 'collection' | 'slug'>): string {
  return `/${page.collection}/${page.slug}`;
}

export function getCollectionPages(id: CollectionId): ContentPage[] {
  return ALL_PAGES.filter((p) => p.collection === id);
}

export function getPage(id: CollectionId, slug: string): ContentPage | undefined {
  return ALL_PAGES.find((p) => p.collection === id && p.slug === slug);
}

/** Standalone pages that are not part of a collection. */
const STATIC_CARDS: Record<string, { title: string; blurb: string }> = {
  '/how-it-works': {
    title: 'How SyncFlix works',
    blurb: 'Rooms, timing signals and the extension, explained plainly.',
  },
  '/faq': {
    title: 'Frequently asked questions',
    blurb: 'Short answers about platforms, devices, sync and privacy.',
  },
};

/** Title and blurb for any internal path, for "related" lists. */
export function getCard(path: string): { href: string; title: string; blurb: string } | null {
  const fixed = STATIC_CARDS[path];
  if (fixed) return { href: path, ...fixed };
  const page = ALL_PAGES.find((p) => pagePath(p) === path);
  return page ? { href: path, ...page.card } : null;
}
