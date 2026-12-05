/**
 * The shape every marketing/SEO page is written in. See ./README.md for the
 * writing rules; this file is the part the compiler enforces.
 *
 * Text fields accept one piece of inline markup: [label](/path) for a link.
 * Nothing else - no HTML, no bold, no emoji.
 */

export type CollectionId = 'features' | 'watch-together' | 'solutions' | 'guides';

export interface Faq {
  q: string;
  /** Plain sentences. The first one should answer the question on its own. */
  a: string;
}

export type Block =
  | { type: 'p'; text: string }
  | { type: 'list'; items: string[] }
  /** Ordered steps. On a guide, the first steps block also becomes HowTo data. */
  | { type: 'steps'; items: { title: string; text: string }[] }
  | { type: 'table'; head: string[]; rows: string[][] }
  | { type: 'note'; text: string };

export interface Section {
  /** Rendered as an h2. Phrase it the way someone would search or ask it. */
  heading: string;
  blocks: Block[];
}

export interface ContentPage {
  collection: CollectionId;
  /** URL segment: lowercase, hyphenated, never changed after publishing. */
  slug: string;
  /** <title> without the brand. Aim for 60 characters or fewer. */
  metaTitle: string;
  /** Meta description. Aim for 150 characters or fewer. */
  description: string;
  h1: string;
  /**
   * The direct answer, shown in a box under the h1: 40-60 words that fully
   * answer the page's question without needing the rest of the page. This is
   * the paragraph search engines and AI assistants quote.
   */
  answer: string;
  /** Three to five short facts shown beside the answer. */
  keyFacts: string[];
  sections: Section[];
  faqs: Faq[];
  /** Site-relative paths of 3-4 pages to read next. */
  related: string[];
  /** ISO date of the last meaningful edit. Shown on the page and in the sitemap. */
  updated: string;
  /** How this page appears on its hub page and in "related" lists. */
  card: { title: string; blurb: string };
}

/** A page outside the sections, rendered through the same template. */
export type StandalonePage = Omit<ContentPage, 'collection' | 'slug'>;

export interface Collection {
  id: CollectionId;
  /** Breadcrumb and nav label. */
  label: string;
  metaTitle: string;
  description: string;
  h1: string;
  intro: string;
}
