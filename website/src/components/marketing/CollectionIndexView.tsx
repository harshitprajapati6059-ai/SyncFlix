import React from 'react';
import type { CollectionId } from '@/content/types';
import { COLLECTIONS, getCollectionPages, pagePath } from '@/content';
import { JsonLd, breadcrumbLd } from '@/lib/seo/jsonld';
import { absoluteUrl } from '@/lib/seo/site';
import MarketingShell, { Breadcrumbs, CardGrid, CtaBand, type Crumb } from './MarketingShell';

/** A section's hub page: its intro and a card for every page in it. */
export default function CollectionIndexView({ id }: { id: CollectionId }) {
  const collection = COLLECTIONS[id];
  const pages = getCollectionPages(id);
  const crumbs: Crumb[] = [
    { name: 'Home', path: '/' },
    { name: collection.label, path: `/${id}` },
  ];

  return (
    <MarketingShell>
      <JsonLd data={breadcrumbLd(crumbs)} />
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'CollectionPage',
          name: collection.h1,
          description: collection.description,
          url: absoluteUrl(`/${id}`),
          mainEntity: {
            '@type': 'ItemList',
            itemListElement: pages.map((page, i) => ({
              '@type': 'ListItem',
              position: i + 1,
              name: page.card.title,
              url: absoluteUrl(pagePath(page)),
            })),
          },
        }}
      />

      <div className="mx-auto max-w-4xl px-5 sm:px-6 pt-8 sm:pt-12 pb-16 sm:pb-24">
        <Breadcrumbs items={crumbs} />

        <header className="mt-6 sm:mt-8 max-w-2xl">
          <h1 className="font-display font-normal text-4xl sm:text-[56px] tracking-[-0.015em] leading-[1.04] text-balance">
            {collection.h1}
          </h1>
          <p className="mt-5 text-base sm:text-lg leading-relaxed text-secondary-foreground">
            {collection.intro}
          </p>
        </header>

        <div className="mt-10">
          <CardGrid
            cards={pages.map((page) => ({
              href: pagePath(page),
              title: page.card.title,
              blurb: page.card.blurb,
            }))}
          />
        </div>

        <div className="mt-16">
          <CtaBand />
        </div>
      </div>
    </MarketingShell>
  );
}
