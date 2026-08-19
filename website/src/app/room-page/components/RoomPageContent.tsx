'use client';

import React, { Suspense, useEffect, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { RoomProvider } from '@/context/RoomContext';
import RoomHeader from './RoomHeader';
import RoomLayout from './RoomLayout';
import RoomConnecting from './RoomConnecting';
import RoomHandedOff from './RoomHandedOff';
import VideoCallPiP from './VideoCallPiP';
import CallAudio from './CallAudio';
import CallHotkeys from './CallHotkeys';
import { useRoom } from '@/context/RoomContext';
import { useExtensionSidebar } from '@/hooks/useExtensionSidebar';

function RoomInner() {
  const { connectionStatus } = useRoom();

  if (connectionStatus === 'connecting') {
    return <RoomConnecting />;
  }

  return (
    // All three are mounted here rather than inside VideoCallPanel so they stay
    // alive regardless of which sidebar tab is currently open: picture-in-
    // picture so it can auto-enter when the call goes off screen, the call's
    // audio so opening Users or Chat never silences the room, and the keyboard
    // so a shortcut still works from the tab you switched to.
    <VideoCallPiP>
      <div className="flex flex-col h-screen supports-[height:100dvh]:h-dvh bg-background overflow-hidden">
        <RoomHeader />
        <RoomLayout />
      </div>
      <CallAudio />
      <CallHotkeys />
    </VideoCallPiP>
  );
}

function RoomPageInner() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const code = searchParams?.get('code') ?? null;
  const role = searchParams?.get('role') === 'host';

  // Read from outside the provider on purpose: handing the room to the docked
  // sidebar means unmounting the provider entirely, which a flag living inside
  // it could never do. See useExtensionSidebar.
  const { sidebarActive } = useExtensionSidebar();

  // Recorded during render, deliberately. This render is the one that unmounts
  // the provider, and the provider's cleanup - which React runs straight after
  // it - is the last moment at which "handed over" can still be told apart from
  // "left the room". An effect would run after that cleanup, too late to stop
  // this tab from announcing the sidebar's departure on its behalf.
  const handoffRef = useRef(false);
  if (sidebarActive) handoffRef.current = true;

  // No code → nothing to connect to. Send the user to the join flow instead of
  // silently dropping them into a hardcoded phantom room.
  useEffect(() => {
    if (!code) router.replace('/join-room');
  }, [code, router]);

  if (!code) return <RoomConnecting />;

  if (sidebarActive) return <RoomHandedOff code={code} />;

  return (
    <RoomProvider roomCode={code} isHost={role} handoffRef={handoffRef}>
      <RoomInner />
    </RoomProvider>
  );
}

export default function RoomPageContent() {
  return (
    <Suspense fallback={<RoomConnecting />}>
      <RoomPageInner />
    </Suspense>
  );
}
