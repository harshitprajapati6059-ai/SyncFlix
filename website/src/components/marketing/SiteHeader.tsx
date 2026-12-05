import React from 'react';
import Link from 'next/link';
import { ArrowRight, Menu } from 'lucide-react';
import SyncLogo from '@/components/ui/SyncLogo';
import { HEADER_LINKS } from '@/content/nav';

/**
 * Header for content pages.
 *
 * Deliberately has no client JavaScript: the phone menu is a native <details>
 * element. Content pages are meant to be the fastest pages on the site, and a
 * menu is not worth hydrating a component for.
 */
export default function SiteHeader() {
  return (
    <header className="sticky top-0 z-50 border-b border-border/60 bg-background/80 backdrop-blur-md pad-t-safe">
      <div className="relative max-w-6xl mx-auto flex items-center justify-between px-5 sm:px-6 py-3">
        <Link href="/" className="flex items-center gap-2.5" aria-label="SyncFlix home">
          <SyncLogo size={26} />
          <span className="text-base font-semibold tracking-tight">SyncFlix</span>
        </Link>

        <nav
          aria-label="Main"
          className="hidden md:flex items-center gap-6 text-sm text-secondary-foreground"
        >
          {HEADER_LINKS.map(({ href, label }) => (
            <Link
              key={href}
              href={href}
              className="hover:text-foreground transition-colors duration-150"
            >
              {label}
            </Link>
          ))}
        </nav>

        <div className="flex items-center gap-1">
          <Link
            href="/start"
            className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:brightness-110 transition-all duration-150"
          >
            Open App
            <ArrowRight size={14} />
          </Link>

          <details className="md:hidden group">
            <summary
              aria-label="Menu"
              className="list-none [&::-webkit-details-marker]:hidden inline-flex items-center justify-center w-11 h-11 -mr-2 rounded-lg text-secondary-foreground hover:text-foreground cursor-pointer"
            >
              <Menu size={20} />
            </summary>
            <nav
              aria-label="Main"
              className="absolute inset-x-0 top-full border-b border-border/60 bg-background px-5 py-2 flex flex-col"
            >
              {HEADER_LINKS.map(({ href, label }) => (
                <Link
                  key={href}
                  href={href}
                  className="py-3 text-sm text-secondary-foreground hover:text-foreground"
                >
                  {label}
                </Link>
              ))}
            </nav>
          </details>
        </div>
      </div>
    </header>
  );
}
