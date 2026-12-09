import React from 'react';
import type { Block, ContentPage, Faq, StandalonePage } from '@/content/types';
import { COLLECTIONS, pagePath } from '@/content';
import { JsonLd, articleLd, breadcrumbLd, faqLd, howToLd } from '@/lib/seo/jsonld';
import MarketingShell, {
  Breadcrumbs,
  CtaBand,
  RelatedLinks,
  formatUpdated,
  type Crumb,
} from './MarketingShell';
import RichText from './RichText';

/**
 * The one template every content page is rendered through.
 *
 * The order is fixed and is the "format" of an SEO page on this site:
 *
 *   breadcrumb → h1 → short answer → key facts → on this page →
 *   sections (h2) → FAQ (h3 questions) → call to action → related pages
 *
 * Plus the matching structured data. Pages differ only in their content, which
 * lives in src/content - see the README there.
 */

function headingId(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function BlockView({ block }: { block: Block }) {
  switch (block.type) {
    case 'p':
      return (
        <p>
          <RichText text={block.text} />
        </p>
      );
    case 'list':
      return (
        <ul className="space-y-2.5">
          {block.items.map((item) => (
            <li key={item} className="flex gap-3">
              <span
                aria-hidden
                className="mt-[0.6em] h-1.5 w-1.5 shrink-0 rounded-full bg-primary"
              />
              <span className="min-w-0">
                <RichText text={item} />
              </span>
            </li>
          ))}
        </ul>
      );
    case 'steps':
      return (
        <ol className="space-y-3">
          {block.items.map((step, i) => (
            <li key={step.title} className="card flex gap-4 p-4 sm:p-5">
              <span className="font-mono-data flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--status-synced-bg)] text-sm font-semibold text-primary">
                {i + 1}
              </span>
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-foreground">{step.title}</h3>
                <p className="mt-1">
                  <RichText text={step.text} />
                </p>
              </div>
            </li>
          ))}
        </ol>
      );
    case 'table':
      return (
        // Up to three columns fit a phone as they are. Wider tables scroll inside
        // their own box, so the page itself never scrolls sideways.
        <div className="card overflow-x-auto scrollbar-thin">
          <table
            className={`w-full border-collapse text-left text-sm ${
              block.head.length > 3 ? 'min-w-[560px]' : ''
            }`}
          >
            <thead>
              <tr>
                {block.head.map((cell, i) => (
                  <th
                    key={`${cell}-${i}`}
                    scope="col"
                    className="border-b border-border px-3 sm:px-4 py-3 font-semibold text-foreground"
                  >
                    {cell}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row) => (
                <tr key={row[0]} className="border-b border-border/60 last:border-b-0">
                  {row.map((cell, i) =>
                    i === 0 ? (
                      <th
                        key={i}
                        scope="row"
                        className="px-3 sm:px-4 py-3 align-top font-medium text-foreground"
                      >
                        {cell}
                      </th>
                    ) : (
                      <td key={i} className="px-3 sm:px-4 py-3 align-top">
                        {cell}
                      </td>
                    )
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'note':
      return (
        <p className="rounded-xl border border-border bg-muted/50 px-4 py-3 text-sm">
          <RichText text={block.text} />
        </p>
      );
  }
}

export function FaqList({ faqs }: { faqs: Faq[] }) {
  return (
    <div className="divide-y divide-border/60 border-y border-border/60">
      {faqs.map((faq) => (
        <div key={faq.q} className="py-5">
          <h3 className="text-base sm:text-lg font-semibold text-foreground">{faq.q}</h3>
          <p className="mt-2">
            <RichText text={faq.a} />
          </p>
        </div>
      ))}
    </div>
  );
}

/** The boxed direct answer under the h1. */
export function AnswerBox({ text }: { text: string }) {
  return (
    <div className="rounded-2xl border border-primary/30 bg-[var(--status-synced-bg)] p-5 sm:p-6">
      <p className="text-xs font-semibold uppercase tracking-wider text-primary">Short answer</p>
      <p className="mt-2 text-base sm:text-lg leading-relaxed text-foreground">
        <RichText text={text} />
      </p>
    </div>
  );
}

export default function ContentPageView({ page }: { page: ContentPage }) {
  const collection = COLLECTIONS[page.collection];
  const path = pagePath(page);
  return (
    <PageLayout
      page={page}
      path={path}
      crumbs={[
        { name: 'Home', path: '/' },
        { name: collection.label, path: `/${collection.id}` },
        { name: page.card.title, path },
      ]}
    />
  );
}

/** The same template for a page that is not part of a section (/how-it-works). */
export function StandalonePageView({ page, path }: { page: StandalonePage; path: string }) {
  return (
    <PageLayout
      page={page}
      path={path}
      crumbs={[
        { name: 'Home', path: '/' },
        { name: page.card.title, path },
      ]}
    />
  );
}

function PageLayout({
  page,
  path,
  crumbs,
}: {
  page: StandalonePage & { collection?: ContentPage['collection'] };
  path: string;
  crumbs: Crumb[];
}) {
  const howTo = page.collection === 'guides' ? howToLd(page, path) : null;

  return (
    <MarketingShell>
      <JsonLd data={breadcrumbLd(crumbs)} />
      <JsonLd data={articleLd(page, path)} />
      {page.faqs.length > 0 && <JsonLd data={faqLd(page.faqs)} />}
      {howTo && <JsonLd data={howTo} />}

      <article className="mx-auto max-w-3xl px-5 sm:px-6 pt-8 sm:pt-12 pb-16 sm:pb-24">
        <Breadcrumbs items={crumbs} />

        <header className="mt-6 sm:mt-8">
          <h1 className="font-display font-normal text-4xl sm:text-[56px] tracking-[-0.015em] leading-[1.04] text-balance">
            {page.h1}
          </h1>
          <p className="mt-4 text-xs text-secondary-foreground">
            Updated <time dateTime={page.updated}>{formatUpdated(page.updated)}</time>
          </p>
        </header>

        <div className="mt-8">
          <AnswerBox text={page.answer} />
        </div>

        <ul className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm">
          {page.keyFacts.map((fact) => (
            <li
              key={fact}
              className="flex items-start gap-2.5 rounded-xl border border-border bg-card px-4 py-3 text-foreground"
            >
              <span
                aria-hidden
                className="mt-[0.5em] h-1.5 w-1.5 shrink-0 rounded-full bg-primary"
              />
              {fact}
            </li>
          ))}
        </ul>

        <nav aria-label="On this page" className="mt-10 text-sm">
          <p className="font-semibold text-foreground">On this page</p>
          <ul className="mt-2 space-y-0.5">
            {page.sections.map((section) => (
              <li key={section.heading}>
                <a
                  href={`#${headingId(section.heading)}`}
                  className="inline-block py-1.5 text-secondary-foreground hover:text-primary"
                >
                  {section.heading}
                </a>
              </li>
            ))}
            {page.faqs.length > 0 && (
              <li>
                <a
                  href="#faq"
                  className="inline-block py-1.5 text-secondary-foreground hover:text-primary"
                >
                  Frequently asked questions
                </a>
              </li>
            )}
          </ul>
        </nav>

        <div className="mt-12 space-y-12 text-base leading-relaxed text-secondary-foreground">
          {page.sections.map((section) => (
            <section key={section.heading} aria-labelledby={headingId(section.heading)}>
              <h2
                id={headingId(section.heading)}
                className="scroll-mt-24 font-display font-normal text-[28px] sm:text-[34px] leading-[1.1] tracking-[-0.01em] text-foreground text-balance"
              >
                {section.heading}
              </h2>
              <div className="mt-5 space-y-5">
                {section.blocks.map((block, i) => (
                  <BlockView key={i} block={block} />
                ))}
              </div>
            </section>
          ))}

          {page.faqs.length > 0 && (
            <section aria-labelledby="faq">
              <h2
                id="faq"
                className="scroll-mt-24 font-display font-normal text-[28px] sm:text-[34px] leading-[1.1] tracking-[-0.01em] text-foreground"
              >
                Frequently asked questions
              </h2>
              <div className="mt-5">
                <FaqList faqs={page.faqs} />
              </div>
            </section>
          )}
        </div>

        <div className="mt-16 space-y-16">
          <CtaBand />
          <RelatedLinks paths={page.related} />
        </div>
      </article>
    </MarketingShell>
  );
}
