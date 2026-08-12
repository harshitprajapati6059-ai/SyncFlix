import React from 'react';
import type { Metadata } from 'next';
import CompanionContent from './components/CompanionContent';

export const metadata: Metadata = {
  title: 'SyncFlix Sidebar',
  description: 'Your room, docked beside what you are watching.',
  // Never a destination in its own right - it is only ever reached as the frame
  // the extension docks into a streaming page.
  robots: { index: false, follow: false },
};

export default function CompanionPage() {
  return <CompanionContent />;
}
