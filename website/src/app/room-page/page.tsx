import React from 'react';
import type { Metadata } from 'next';
import RoomPageContent from './components/RoomPageContent';

export const metadata: Metadata = {
  title: 'Watch Room',
  description: 'Your synchronized watch session. Playback stays in sync for everyone in the room.',
  // A private, per-session screen: nothing here is meant to be found by search.
  robots: { index: false, follow: false },
};

export default function RoomPage() {
  return <RoomPageContent />;
}
