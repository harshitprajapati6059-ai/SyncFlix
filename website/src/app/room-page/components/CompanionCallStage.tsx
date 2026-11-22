'use client';

/**
 * The call as the docked sidebar shows it: the video, edge to edge, and nothing
 * standing on it that isn't being used.
 *
 * The third surface built on CallStage, and the closest sibling of
 * TheaterCallStage - a pointer either moves or it doesn't, and forty years of
 * video players have settled what that means. What differs is only what a
 * column three hundred-odd pixels wide can hold:
 *
 *   - The bar folds. At full width the floating row is 344px of buttons and the
 *     sidebar can be dragged down to 300, so everything occasional goes behind
 *     one menu - see CallControls' `overflow`.
 *   - The self-view is sized to be looked at rather than tolerated. This is the
 *     only surface with nowhere else to show you yourself: the maximised call
 *     and picture-in-picture both belong to a room tab that has stood down by
 *     the time this is on screen. See CallStage's `prominentSelf`.
 *   - There is no full screen and no way back to a room. The film is already
 *     full screen, a few hundred pixels to the left, and this panel is what is
 *     beside it.
 *
 * What it replaces is the sidebar panel: a "VIDEO CALL" header repeating the
 * tab directly above it, a count pill, a bordered strip of buttons under the
 * video, and a 115px thumbnail of your own camera floating in the corner. All
 * of that was the app announcing itself over the top of the call.
 */

import React, { useEffect, useRef, useState } from 'react';
import { Users } from 'lucide-react';
import { useRoom } from '@/context/RoomContext';
import { useIdleChrome } from '@/hooks/useIdleChrome';
import CallStage from './CallStage';
import { CallControls } from './VideoCallTiles';
import { AppleEmojiText } from '@/components/AppleEmoji';

/**
 * How long the controls stay after the pointer stops.
 *
 * The theatre's timing, for the theatre's reason: getting them back costs a
 * twitch of the wrist, not a deliberate tap on somebody's face.
 */
const IDLE_MS = 2600;
/** What the floating bar claims before it has been measured. */
const BOTTOM_BAR_FALLBACK = 80;

export default function CompanionCallStage() {
  const { users, currentUser, videoCallState } = useRoom();
  const barRef = useRef<HTMLDivElement>(null);

  const [barHeight, setBarHeight] = useState(BOTTOM_BAR_FALLBACK);
  const [menuUp, setMenuUp] = useState(false);
  const { visible, reveal } = useIdleChrome(IDLE_MS, menuUp);

  const inCall = users.filter((u) => u.inCall && u.userId !== currentUser?.userId);
  const headcount = inCall.length + (videoCallState.inCall ? 1 : 0);
  const presenter = inCall.find((u) => u.screenSharing);

  // Measured, not assumed: the bar loses its pop-out button where the browser
  // has no picture-in-picture, and the stage needs the real number to park the
  // self-view clear of it.
  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const measure = () => setBarHeight(Math.round(el.getBoundingClientRect().height) + 20);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      onPointerMove={reveal}
      onPointerDown={reveal}
      // The cursor goes with the controls, for the same reason they go: parked
      // over someone's face for the length of a film, it is the one piece of
      // chrome that cannot be faded, only removed.
      className={`relative h-full w-full bg-black overflow-hidden ${visible ? '' : 'cursor-none'}`}
    >
      <CallStage
        immersive
        prominentSelf
        bottomInset={barHeight}
        chromeVisible={visible}
        onInteract={reveal}
      />

      {/* Scrims: white type over an unknown frame is only legible with
          something behind it, and they fade with what they exist to make
          readable. */}
      <div
        aria-hidden
        className={`absolute inset-x-0 top-0 h-20 z-10 pointer-events-none bg-gradient-to-b from-black/55 to-transparent transition-opacity duration-300 ${
          visible ? 'opacity-100' : 'opacity-0'
        }`}
      />
      <div
        aria-hidden
        className={`absolute inset-x-0 bottom-0 h-32 z-10 pointer-events-none bg-gradient-to-t from-black/60 to-transparent transition-opacity duration-300 ${
          visible ? 'opacity-100' : 'opacity-0'
        }`}
      />

      {/* Who is here. The count only - a narrow column has no room for the
          keyboard legend the theatre prints, and the tooltips carry it. */}
      <div
        className={`absolute inset-x-0 top-0 z-30 flex items-center gap-2 px-3 py-3 transition-all duration-300 ${
          visible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-2 pointer-events-none'
        }`}
      >
        <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/45 backdrop-blur-sm text-xs font-semibold text-white shrink-0">
          <Users size={13} />
          <span className="font-mono-data">{headcount}</span>
        </span>
        {presenter && (
          <span className="truncate px-2.5 py-1 rounded-full bg-primary/20 text-xs font-medium text-primary">
            <AppleEmojiText text={presenter.username} size={12} /> is presenting
          </span>
        )}
      </div>

      <div
        className={`absolute inset-x-0 bottom-0 z-30 flex justify-center px-2 pb-3 transition-all duration-300 ${
          visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4 pointer-events-none'
        }`}
      >
        <div ref={barRef}>
          <CallControls
            variant="floating"
            overflow
            onInteract={reveal}
            onOverlayOpenChange={setMenuUp}
          />
        </div>
      </div>
    </div>
  );
}
