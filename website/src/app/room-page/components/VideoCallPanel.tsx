'use client';

import React from 'react';
import { Video, PhoneCall, Maximize2, Minimize2, WifiOff } from 'lucide-react';
import { useRoom } from '@/context/RoomContext';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import type { CallMediaError } from '@/types/room';
import { CallControls } from './VideoCallTiles';
import CallStage from './CallStage';
import MobileCallStage from './MobileCallStage';
import TheaterCallStage from './TheaterCallStage';
import CompanionCallStage from './CompanionCallStage';

const MEDIA_ERROR_TEXT: Record<CallMediaError, string> = {
  denied:
    "Camera/mic access was denied - you can see and hear everyone, but they can't see or hear you.",
  // Phones opening a dev server by LAN IP land here. No permission prompt will
  // ever appear, so pointing at browser settings would send them in circles.
  insecure:
    'Camera and mic need a secure connection. Open this room over https (or on localhost) to be seen and heard.',
  unavailable: 'No camera or mic found - you can still see and hear everyone else.',
};

/**
 * Why the join button is unavailable while the room channel is down.
 *
 * The call is negotiated over that channel - hello, offers, answers, candidates
 * are all broadcasts on it - so joining without it opens the camera and reaches
 * nobody. Saying so here, on the control that would do it, is the difference
 * between a wait and an unexplained call of one. Supabase reconnects by itself,
 * and the button comes back with it.
 */
const ROOM_OFFLINE_TEXT = {
  error: "Can't reach the room right now, so there's no call to join. Reconnecting...",
  disconnected: 'Disconnected from the room - the call comes back when the connection does.',
} as const;

interface VideoCallPanelProps {
  /** True while the call has taken over the whole room area. */
  maximized?: boolean;
  /** Omitted on surfaces that have nothing to expand into (e.g. the PiP window). */
  onToggleMaximize?: () => void;
  /**
   * This is the sidebar docked into a streaming page.
   *
   * On a call it hands over to CompanionCallStage entirely - the panel's header
   * and bordered control strip are the wrong chrome for a column that is
   * already devoted to the call. Off one, only the section header goes: the tab
   * directly above already says "Call", and the empty state below says the rest.
   */
  docked?: boolean;
}

export default function VideoCallPanel({
  maximized,
  onToggleMaximize,
  docked = false,
}: VideoCallPanelProps) {
  const { users, currentUser, videoCallState, joinCall, connectionStatus } = useRoom();
  // Matches Tailwind's md breakpoint - below it the video tab *is* the screen,
  // which is a different surface to a 320px rail, not a narrower one.
  const isPhoneWidth = useMediaQuery('(max-width: 767px)');

  const inCallUsers = users.filter((u) => u.inCall && u.userId !== currentUser?.userId);
  const inCallCount = inCallUsers.length + (videoCallState.inCall ? 1 : 0);
  // Nothing to maximise until you're actually on the call, and the phone layout
  // already gives the video tab the whole screen.
  const canMaximize = Boolean(onToggleMaximize) && videoCallState.inCall;
  // 'connecting' never reaches here - the room renders its own connecting
  // screen until the channel is up - so anything that isn't 'connected' is a
  // channel that was working and has broken.
  const roomOffline = connectionStatus !== 'connected';
  const offlineText =
    connectionStatus === 'disconnected' ? ROOM_OFFLINE_TEXT.disconnected : ROOM_OFFLINE_TEXT.error;

  // A surface that has been given over to the call drops the panel chrome
  // entirely: no section header, no scroll container, controls floating over
  // the video. Which one you get depends on what is pointing at it - a phone
  // toggles its controls with a tap, a desktop reveals them with the mouse -
  // but both are the same stage underneath, and neither is this panel.
  // The docked sidebar is checked first: its iframe viewport is 300-640px wide,
  // so isPhoneWidth is always true inside it, and without this the panel would
  // render the phone stage (safe-area padding, tap-to-toggle chrome, an
  // unconditional "Switch camera" row) on a desktop. The docked surface is its
  // own thing, not a narrow phone.
  if (docked && videoCallState.inCall) return <CompanionCallStage />;
  if (isPhoneWidth && videoCallState.inCall) return <MobileCallStage />;
  if (maximized && videoCallState.inCall && onToggleMaximize) {
    return <TheaterCallStage onExit={onToggleMaximize} />;
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header. Dropped in the docked sidebar, where the tab above it has just
          said the same word. */}
      {!docked && (
        <div className="flex items-center justify-between px-4 py-3 border-b border-border shrink-0">
          <div className="flex items-center gap-2">
            <Video size={13} className="text-muted-foreground" />
            <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
              Video Call
            </span>
          </div>
          <div className="flex items-center gap-2">
            {inCallCount > 0 && (
              <span className="text-xs font-mono-data font-semibold text-foreground bg-muted px-2 py-0.5 rounded-full">
                {inCallCount}
              </span>
            )}
            {canMaximize && (
              <button
                onClick={onToggleMaximize}
                title={maximized ? 'Back to the room (Esc)' : 'Maximise call'}
                aria-label={maximized ? 'Back to the room' : 'Maximise call'}
                className="hidden md:inline-flex w-7 h-7 rounded-md items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              >
                {maximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Tiles / empty state.
          The stage sizes itself to this box rather than scrolling inside it -
          it is the whole point of the layout that everyone is visible at once -
          so the overflow stays here and the height is pinned. */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {!videoCallState.inCall ? (
          <div className="flex flex-col items-center justify-center h-full gap-3 text-center px-6">
            <Video size={28} className="text-muted-foreground opacity-40" />
            <p className="text-xs text-muted-foreground">
              {inCallCount > 0
                ? `${inCallCount} ${inCallCount === 1 ? 'person is' : 'people are'} already on the call`
                : 'No one is on a call yet'}
            </p>
            <button
              onClick={() => joinCall()}
              disabled={roomOffline}
              title={roomOffline ? offlineText : undefined}
              className="btn-primary inline-flex items-center gap-2 !px-4 !py-2 text-xs"
            >
              <PhoneCall size={13} />
              Join call
            </button>
            {/* The broken room comes first: it is why the button above is dead,
                and a stale media warning underneath it would be answering a
                question nobody is asking yet. */}
            {roomOffline ? (
              <p className="flex items-start gap-1.5 text-[10px] text-[var(--status-error)] max-w-[240px]">
                <WifiOff size={12} className="shrink-0 mt-px" />
                <span>{offlineText}</span>
              </p>
            ) : (
              videoCallState.mediaError && (
                <p className="text-[10px] text-[var(--status-error)] max-w-[240px]">
                  {MEDIA_ERROR_TEXT[videoCallState.mediaError]}
                </p>
              )
            )}
          </div>
        ) : (
          <CallStage immersive={maximized} />
        )}
      </div>

      {videoCallState.inCall && <CallControls />}
    </div>
  );
}
