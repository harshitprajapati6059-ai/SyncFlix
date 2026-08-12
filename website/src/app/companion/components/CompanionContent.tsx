'use client';

/**
 * The room, running as the panel docked beside a streaming page.
 *
 * Everything below the provider is the room page's own components - the call
 * tiles, the chat, the reactions - laid out for a column a few hundred pixels
 * wide instead of a window. There is deliberately no second implementation of
 * any of it.
 *
 * Identity comes from the URL. This document is a third-party frame on the
 * streaming site's origin, so Chrome partitions its storage: it cannot read the
 * sessionStorage identity its own origin holds in the room tab, and left to
 * mint its own it would walk into the room as a stranger standing next to the
 * person it actually is. The extension builds the URL - see
 * website/extension/src/sidebar.ts.
 */

import React, { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { RoomProvider } from '@/context/RoomContext';
import { useRoom } from '@/context/RoomContext';
import type { SessionIdentity } from '@/utils/session';
import CompanionLayout from './CompanionLayout';
import CallAudio from '@/app/room-page/components/CallAudio';
import RoomConnecting from '@/app/room-page/components/RoomConnecting';

function CompanionInner() {
  const { connectionStatus } = useRoom();

  if (connectionStatus === 'connecting') return <RoomConnecting />;

  return (
    <>
      <CompanionLayout />
      {/* The call's audio, mounted once above the tabs so switching to Chat
          never silences the room - same reason the room page mounts it at the
          top rather than inside the call panel. */}
      <CallAudio />
    </>
  );
}

function CompanionParams() {
  const searchParams = useSearchParams();
  const code = searchParams?.get('code') ?? '';
  const userId = searchParams?.get('uid') ?? '';
  const username = searchParams?.get('name') ?? '';
  const role = searchParams?.get('role') === 'host' ? 'host' : 'viewer';

  // Missing identity is not something to paper over with a generated one: that
  // is precisely the double-seat this route exists to avoid.
  if (!code || !userId) {
    return (
      <div className="flex flex-col items-center justify-center h-dvh gap-2 px-6 text-center bg-background">
        <p className="text-sm font-semibold text-foreground">Sidebar couldn’t open</p>
        <p className="text-xs text-muted-foreground leading-relaxed">
          It didn’t receive a room to join. Open your SyncFlix room tab and use “Move to sidebar”
          there.
        </p>
      </div>
    );
  }

  const identity: SessionIdentity = { userId, username: username || 'Guest', role };

  return (
    <RoomProvider roomCode={code} isHost={role === 'host'} identityOverride={identity}>
      <CompanionInner />
    </RoomProvider>
  );
}

export default function CompanionContent() {
  return (
    <Suspense fallback={<RoomConnecting />}>
      <CompanionParams />
    </Suspense>
  );
}
