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

import React, { Suspense, useEffect, useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import { RoomProvider } from '@/context/RoomContext';
import { useRoom } from '@/context/RoomContext';
import type { SessionIdentity } from '@/utils/session';
import type { JoinPreferences } from '@/services/webrtc';
import { announceSidebarReady } from '@/services/sidebarFrame';
import CompanionLayout from './CompanionLayout';
import CallAudio from '@/app/room-page/components/CallAudio';
import CallHotkeys from '@/app/room-page/components/CallHotkeys';
import RoomConnecting, { RoomUnreachable } from '@/app/room-page/components/RoomConnecting';

function CompanionInner() {
  const { connectionStatus, room } = useRoom();

  if (connectionStatus === 'connecting') return <RoomConnecting />;
  // Same screen the room page shows: without it a dead backend left the panel
  // on its normal layout with a red dot and nothing to explain it.
  if (connectionStatus === 'error') return <RoomUnreachable code={room?.code ?? ''} />;

  return (
    <>
      <CompanionLayout />
      {/* The call's audio, mounted once above the tabs so switching to Chat
          never silences the room - same reason the room page mounts it at the
          top rather than inside the call panel. */}
      <CallAudio />
      {/* And the keyboard, mounted here for exactly the same reason: the call
          does not stop when you switch to Chat, so Ctrl+D must not either.
          Without push-to-talk - Space belongs to the player this panel is
          docked beside, where it is play/pause. See useCallHotkeys. */}
      <CallHotkeys pushToTalk={false} />
    </>
  );
}

function CompanionParams() {
  const searchParams = useSearchParams();
  const code = searchParams?.get('code') ?? '';
  const userId = searchParams?.get('uid') ?? '';
  const username = searchParams?.get('name') ?? '';
  const role = searchParams?.get('role') === 'host' ? 'host' : 'viewer';

  /**
   * A call in progress in the tab that sent us here, to walk straight back
   * into. Absent on every other way of opening the panel - the launcher pill,
   * a re-dock after a navigation - which arrive without a call to resume.
   *
   * Memoised because it is a prop the provider watches: a fresh object on every
   * render would be a fresh instruction on every render.
   */
  const resumeCall: JoinPreferences | null = useMemo(
    () =>
      searchParams?.get('call') === '1'
        ? { camera: searchParams.get('cam') === '1', mic: searchParams.get('mic') === '1' }
        : null,
    [searchParams]
  );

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
    <RoomProvider
      roomCode={code}
      isHost={role === 'host'}
      identityOverride={identity}
      resumeCall={resumeCall}
    >
      <CompanionInner />
    </RoomProvider>
  );
}

export default function CompanionContent() {
  // Announced from here rather than from inside the provider: the point is that
  // this document loaded and is running, which is true well before the room
  // connects - and is still true on the error path above, where there is no
  // provider at all.
  useEffect(() => {
    announceSidebarReady();
  }, []);

  return (
    <Suspense fallback={<RoomConnecting />}>
      <CompanionParams />
    </Suspense>
  );
}
