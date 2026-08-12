'use client';

import React, { Suspense, useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { RoomProvider } from '@/context/RoomContext';
import RoomHeader from './RoomHeader';
import RoomLayout from './RoomLayout';
import RoomConnecting from './RoomConnecting';
import RoomHandedOff from './RoomHandedOff';
import VideoCallPiP from './VideoCallPiP';
import CallAudio from './CallAudio';
import { useRoom } from '@/context/RoomContext';
import { useExtensionSidebar } from '@/hooks/useExtensionSidebar';

function RoomInner() {
  const { connectionStatus } = useRoom();

  if (connectionStatus === 'connecting') {
    return <RoomConnecting />;
  }

  return (
    // Both are mounted here rather than inside VideoCallPanel so they stay
    // alive regardless of which sidebar tab is currently open: picture-in-
    // picture so it can auto-enter when the call goes off screen, and the
    // call's audio so opening Users or Chat never silences the room.
    <VideoCallPiP>
      <div className="flex flex-col h-screen supports-[height:100dvh]:h-dvh bg-background overflow-hidden">
        <RoomHeader />
        <RoomLayout />
      </div>
      <CallAudio />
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

  // No code → nothing to connect to. Send the user to the join flow instead of
  // silently dropping them into a hardcoded phantom room.
  useEffect(() => {
    if (!code) router.replace('/join-room');
  }, [code, router]);

  if (!code) return <RoomConnecting />;

  if (sidebarActive) return <RoomHandedOff code={code} />;

  return (
    <RoomProvider roomCode={code} isHost={role}>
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
