import React from 'react';
import Link from 'next/link';
import SyncLogo from '@/components/ui/SyncLogo';
import { FOOTER_COLUMNS } from '@/content/nav';

/**
 * The site-wide footer. Shared by the landing page and every content page, so
 * each of them links to the main pages of every section - which is what lets a
 * crawler (and a reader) reach any page from any other in two clicks.
 */
export default function SiteFooter() {
  return (
    <footer className="border-t border-border/60 px-5 sm:px-6 pt-12 pb-8">
      <div className="max-w-6xl mx-auto">
        <nav
          aria-label="Footer"
          className="grid grid-cols-2 md:grid-cols-4 gap-x-6 gap-y-10 text-sm"
        >
          {FOOTER_COLUMNS.map((column) => (
            <div key={column.title}>
              <p className="font-semibold text-foreground mb-3">{column.title}</p>
              <ul className="space-y-1">
                {column.links.map((link) => (
                  <li key={link.href}>
                    <Link
                      href={link.href}
                      className="inline-block py-1.5 text-secondary-foreground hover:text-foreground transition-colors duration-150"
                    >
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>

        <div className="mt-12 pt-6 border-t border-border/60 flex flex-col sm:flex-row items-center justify-between gap-4">
          <Link href="/" className="flex items-center gap-2">
            <SyncLogo size={20} />
            <span className="text-sm font-medium text-secondary-foreground">
              SyncFlix. Minimal UI. Maximum Synchronization.
            </span>
          </Link>
          <span className="text-xs text-secondary-foreground">
            © {new Date().getFullYear()} SyncFlix
          </span>
        </div>
      </div>
    </footer>
  );
}
