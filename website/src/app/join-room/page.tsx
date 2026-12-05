import React, { Suspense } from 'react';
import type { Metadata } from 'next';
import JoinRoomContent from './components/JoinRoomContent';
import JoinRoomLoading from './loading';

export const metadata: Metadata = {
  title: 'Join a Room',
  description: 'Enter a 6-character room code to join a synchronized watch session.',
  // Invite links land here as /join-room?code=XXXXXX. Every one of those is a
  // distinct URL to a crawler, and none of them should be in an index.
  robots: { index: false, follow: true },
  alternates: { canonical: '/join-room' },
};

export default function JoinRoomPage() {
  // The form reads ?code= from an invite link via useSearchParams, which has to
  // sit under a Suspense boundary or the page can't be statically rendered.
  // Same skeleton the route's loading.tsx shows, so the hand-off from "route
  // arriving" to "form hydrating" is invisible instead of a flash of empty page.
  return (
    <Suspense fallback={<JoinRoomLoading />}>
      <JoinRoomContent />
    </Suspense>
  );
}
