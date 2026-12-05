import React from 'react';
import type { Metadata } from 'next';
import HomepageContent from '../components/HomepageContent';

export const metadata: Metadata = {
  title: 'Create or Join a Watch Party Room',
  description:
    'Create a free SyncFlix room or join one with a 6-character code. No account needed - pick a name and start watching together.',
  alternates: { canonical: '/start' },
};

/**
 * Create/join screen - previously the homepage, now lives at /start.
 * Server component - no client state needed at this level.
 */
export default function StartPage() {
  return <HomepageContent />;
}
