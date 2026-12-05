import React from 'react';
import type { Metadata } from 'next';
import LandingContent from './components/LandingContent';
import { HOME_FAQS } from '@/content/nav';
import { JsonLd, faqLd, organizationLd, softwareApplicationLd, websiteLd } from '@/lib/seo/jsonld';

// Title, description and cards come from the root layout's defaults; the home
// page only has to claim its own canonical URL.
export const metadata: Metadata = {
  alternates: { canonical: '/' },
};

/**
 * Landing page - marketing entry point.
 * The create/join flow now lives at /start.
 */
export default function HomePage() {
  return (
    <>
      {/* Who publishes the site, what the site is, what the product is, and the
          questions the page answers - in the form search and answer engines read. */}
      <JsonLd data={organizationLd()} />
      <JsonLd data={websiteLd()} />
      <JsonLd data={softwareApplicationLd()} />
      <JsonLd data={faqLd(HOME_FAQS)} />
      <LandingContent />
    </>
  );
}
