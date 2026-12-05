'use client';

import React, { Suspense, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { RoomProvider } from '@/context/RoomContext';
import type { UserRole } from '@/types/room';
import { clearRoomSession, getRoomEntry } from '@/utils/session';
import RoomHeader from './RoomHeader';
import RoomLayout from './RoomLayout';
import RoomConnecting, { RoomUnreachable } from './RoomConnecting';
import { isValidRoomCodeFormat, normalizeRoomCode } from '@/utils/roomCode';
import RoomHandedOff from './RoomHandedOff';
import VideoCallPiP from './VideoCallPiP';
import CallAudio from './CallAudio';
import CallHotkeys from './CallHotkeys';
import { useRoom } from '@/context/RoomContext';
import { useExtensionSidebar } from '@/hooks/useExtensionSidebar';
import { useKeyboardViewport } from '@/hooks/useKeyboardViewport';

function RoomInner() {
  const { connectionStatus, room } = useRoom();
  useKeyboardViewport();

  if (connectionStatus === 'connecting') {
    return <RoomConnecting />;
  }
  // Never reached the room at all. Rendering the room UI here showed an empty,
  // dead room with a red dot and nothing to explain it.
  if (connectionStatus === 'error') {
    return <RoomUnreachable code={room?.code ?? ''} />;
  }

  return (
    // All three are mounted here rather than inside VideoCallPanel so they stay
    // alive regardless of which sidebar tab is currently open: picture-in-
    // picture so it can auto-enter when the call goes off screen, the call's
    // audio so opening Users or Chat never silences the room, and the keyboard
    // so a shortcut still works from the tab you switched to.
    <VideoCallPiP>
      <div className="app-viewport flex flex-col bg-background overflow-hidden">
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
  // The code names the channel, so it must be normalised exactly as the join
  // form does it: a hand-typed or lower-cased URL ("ab12cd") otherwise opened a
  // separate, empty room beside the real one. Anything that isn't a valid code
  // goes back to the join form rather than conjuring a room out of it.
  const rawCode = searchParams?.get('code') ?? '';
  const normalized = normalizeRoomCode(rawCode);
  const code = isValidRoomCodeFormat(normalized) ? normalized : null;

  // Whether this tab may walk straight in, and as what. Deliberately not the
  // URL's &role: anyone can type role=host, and a link opened cold should ask
  // for a name and check the room exists before joining. See getRoomEntry.
  // undefined until read - sessionStorage only exists after mount.
  const [entry, setEntry] = useState<UserRole | null | undefined>(undefined);
  useEffect(() => {
    if (!code) return;
    const check = () => {
      const granted = getRoomEntry(code);
      setEntry(granted);
      if (!granted) router.replace(`/join-room?code=${encodeURIComponent(code)}`);
    };
    check();
    // Back after leaving can restore this page from the back/forward cache,
    // where no effect runs again; the entry it was mounted with is gone by then.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) check();
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [code, router]);

  // Read from outside the provider on purpose: handing the room to the docked
  // sidebar means unmounting the provider entirely, which a flag living inside
  // it could never do. See useExtensionSidebar.
  const { sidebarActive, leftViaSidebar } = useExtensionSidebar();

  // Left from the sidebar: this tab was standing by to take the room back when
  // the panel closed, and doing that now would walk the user straight back
  // into the room they just chose to leave. It goes home instead, and gives up
  // its seat so Back does not quietly rejoin either - the same two things a
  // Leave pressed in this tab does.
  useEffect(() => {
    if (!leftViaSidebar || !code) return;
    clearRoomSession(code);
    window.location.replace('/');
  }, [leftViaSidebar, code]);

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
    if (!code) {
      router.replace(rawCode ? `/join-room?code=${encodeURIComponent(normalized)}` : '/join-room');
      return;
    }
    // Put the canonical spelling in the address bar, so the link people copy
    // from it lands in the same room.
    if (rawCode !== code && typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('code', code);
      window.history.replaceState(window.history.state, '', url.toString());
    }
  }, [code, rawCode, normalized, router]);

  if (!code || !entry) return <RoomConnecting />;

  // Held on the handed-off screen until the navigation above lands, rather
  // than mounting the room for the moment in between.
  if (sidebarActive || leftViaSidebar) return <RoomHandedOff code={code} />;

  return (
    <RoomProvider roomCode={code} isHost={entry === 'host'} handoffRef={handoffRef}>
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
