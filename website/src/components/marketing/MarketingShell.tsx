import React from 'react';
import Link from 'next/link';
import { ChevronRight, Hash, Plus } from 'lucide-react';
import SiteHeader from './SiteHeader';
import SiteFooter from './SiteFooter';
import { getCard } from '@/content';

/**
 * The frame and the shared pieces of every content page.
 *
 * All server components and no animation: these pages exist to be read and
 * crawled, so they ship text and CSS and essentially no JavaScript of their own.
 */

export default function MarketingShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col bg-background text-foreground">
      <SiteHeader />
      <main className="flex-1">{children}</main>
      <SiteFooter />
    </div>
  );
}

export interface Crumb {
  name: string;
  path: string;
}

export function Breadcrumbs({ items }: { items: Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className="text-xs text-secondary-foreground">
      <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        {items.map((item, i) => {
          const last = i === items.length - 1;
          return (
            <li key={item.path} className="flex items-center gap-1.5 min-w-0">
              {i > 0 && <ChevronRight size={12} className="shrink-0 text-muted-foreground" />}
              {last ? (
                <span aria-current="page" className="text-foreground truncate">
                  {item.name}
                </span>
              ) : (
                <Link href={item.path} className="py-1 hover:text-foreground">
                  {item.name}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** The closing call to action every content page ends on. */
export function CtaBand() {
  return (
    <section className="card p-6 sm:p-10 text-center">
      <h2 className="font-display font-normal text-[28px] sm:text-[34px] leading-[1.1] tracking-[-0.01em] text-balance">
        Ready to press play together?
      </h2>
      <p className="mt-3 text-sm sm:text-base text-secondary-foreground">
        Free, no account. Create a room and share the code.
      </p>
      <div className="mt-6 flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3">
        <Link href="/start" className="btn-primary">
          <Plus size={16} />
          Create a room
        </Link>
        <Link href="/join-room" className="btn-secondary">
          <Hash size={16} />
          Join with a code
        </Link>
      </div>
    </section>
  );
}

/** A grid of link cards. Used for hub pages and "related" lists. */
export function CardGrid({ cards }: { cards: { href: string; title: string; blurb: string }[] }) {
  return (
    <ul className="grid sm:grid-cols-2 gap-3 sm:gap-4">
      {cards.map((card) => (
        <li key={card.href}>
          <Link
            href={card.href}
            className="card group flex h-full flex-col p-5 hover:border-primary/60 transition-colors duration-150"
          >
            <span className="flex items-center justify-between gap-3 text-base font-semibold text-foreground">
              {card.title}
              <ChevronRight
                size={16}
                className="shrink-0 text-muted-foreground group-hover:text-primary transition-colors duration-150"
              />
            </span>
            <span className="mt-1.5 text-sm leading-relaxed text-secondary-foreground">
              {card.blurb}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function RelatedLinks({ paths }: { paths: string[] }) {
  const cards = paths.map(getCard).filter((c): c is NonNullable<typeof c> => c !== null);
  if (cards.length === 0) return null;
  return (
    <section aria-labelledby="related-heading">
      <h2
        id="related-heading"
        className="font-display font-normal text-2xl sm:text-[28px] tracking-[-0.01em] mb-5"
      >
        Keep reading
      </h2>
      <CardGrid cards={cards} />
    </section>
  );
}

export function formatUpdated(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}
