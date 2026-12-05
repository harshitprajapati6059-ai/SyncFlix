import React from 'react';
import type { ContentPage, Faq, StandalonePage } from '@/content/types';

type AnyPage = StandalonePage & { collection?: ContentPage['collection'] };
import { SITE_DESCRIPTION, SITE_NAME, SITE_URL, absoluteUrl } from './site';

/**
 * Structured data (schema.org JSON-LD).
 *
 * This is how a page says what it is in a form machines do not have to guess
 * at: search engines use it for rich results, and AI assistants use it to
 * attribute and quote answers. Everything here is generated from the same
 * content the page renders, so the markup can never claim something the
 * visible page does not say.
 */

type Json = Record<string, unknown>;

const ORG_ID = `${SITE_URL}/#organization`;
const SITE_ID = `${SITE_URL}/#website`;
const APP_ID = `${SITE_URL}/#app`;

/** Drops [label](/path) markup, leaving the label. */
export function plainText(text: string): string {
  return text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
}

export function JsonLd({ data }: { data: Json | Json[] }) {
  return (
    <script
      type="application/ld+json"
      // "<" is escaped so no string in the data can close the script element.
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, '\\u003c') }}
    />
  );
}

export function organizationLd(): Json {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    '@id': ORG_ID,
    name: SITE_NAME,
    url: SITE_URL,
    logo: absoluteUrl('/icon.png'),
    description: SITE_DESCRIPTION,
  };
}

export function websiteLd(): Json {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': SITE_ID,
    name: SITE_NAME,
    url: SITE_URL,
    description: SITE_DESCRIPTION,
    inLanguage: 'en',
    publisher: { '@id': ORG_ID },
  };
}

/** The product itself. No ratings or review counts: there are none to cite. */
export function softwareApplicationLd(): Json {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    '@id': APP_ID,
    name: SITE_NAME,
    url: SITE_URL,
    description: SITE_DESCRIPTION,
    applicationCategory: 'EntertainmentApplication',
    operatingSystem: 'Any (web browser)',
    browserRequirements:
      'Requires a modern web browser. Browser extension: Chrome 114+, Brave, Edge.',
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    featureList: [
      'Synchronized playback for Netflix, YouTube and Prime Video',
      'Built-in video calls and text chat',
      'Watch mode sidebar docked beside the video',
      'BRB pause with a shared resume countdown',
      'AI co-watcher in chat',
      'Peer-to-peer streaming of local video files',
      'No account required',
    ],
    publisher: { '@id': ORG_ID },
  };
}

export function breadcrumbLd(items: { name: string; path: string }[]): Json {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: item.name,
      item: absoluteUrl(item.path),
    })),
  };
}

export function faqLd(faqs: Faq[]): Json {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: plainText(f.a) },
    })),
  };
}

export function articleLd(page: AnyPage, path: string): Json {
  return {
    '@context': 'https://schema.org',
    '@type': page.collection === 'guides' ? 'TechArticle' : 'Article',
    headline: page.h1,
    description: page.description,
    abstract: plainText(page.answer),
    url: absoluteUrl(path),
    mainEntityOfPage: absoluteUrl(path),
    image: absoluteUrl('/opengraph-image'),
    dateModified: page.updated,
    datePublished: page.updated,
    inLanguage: 'en',
    author: { '@id': ORG_ID },
    publisher: { '@id': ORG_ID },
    about: { '@id': APP_ID },
  };
}

/** HowTo data from a guide's first steps block, or null if it has none. */
export function howToLd(page: AnyPage, path: string): Json | null {
  for (const section of page.sections) {
    for (const block of section.blocks) {
      if (block.type !== 'steps') continue;
      return {
        '@context': 'https://schema.org',
        '@type': 'HowTo',
        name: page.h1,
        description: plainText(page.answer),
        url: absoluteUrl(path),
        step: block.items.map((s, i) => ({
          '@type': 'HowToStep',
          position: i + 1,
          name: s.title,
          text: plainText(s.text),
        })),
      };
    }
  }
  return null;
}
