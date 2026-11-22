'use client';

/**
 * The call with the room given over to it, on a desktop.
 *
 * The counterpart to MobileCallStage, and the same idea arrived at from the
 * other side: the layout belongs to CallStage, and what lives here is only the
 * chrome a big screen wants around it.
 *
 * Which is not the chrome a phone wants. A phone has one gesture and no cursor,
 * so it toggles the controls with a tap. A desktop has a pointer that is either
 * moving or not, and forty years of video players have settled what that means:
 * move the mouse and the controls come back, leave it still and they go away,
 * along with the cursor itself. There is room for a top bar naming who is here,
 * for real full screen, and for the keyboard, which is where a desktop call is
 * actually driven from.
 *
 * The previous maximised call was the sidebar panel stretched: a section header
 * reading "VIDEO CALL", a count pill, and a bordered control strip below the
 * video. All three are the app announcing itself over the top of the call. None
 * of them is here.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Maximize, Minimize, Minimize2, Users } from 'lucide-react';
import { useRoom } from '@/context/RoomContext';
import { useIdleChrome } from '@/hooks/useIdleChrome';
import CallStage from './CallStage';
import { CallControls } from './VideoCallTiles';
import { AppleEmojiText } from '@/components/AppleEmoji';

/**
 * How long the controls stay after the pointer stops.
 *
 * Shorter than the phone's five seconds, because getting them back costs a
 * twitch of the wrist rather than a deliberate tap on someone's face.
 */
const IDLE_MS = 2600;
/** What the floating bar claims, so the stage keeps its self-view clear of it. */
const BOTTOM_BAR_FALLBACK = 84;

/** A surface control: same shape as the call's own, so the bar reads as one row. */
function SurfaceButton({
  onClick,
  title,
  children,
}: {
  onClick: () => void;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      title={title}
      aria-label={title}
      className="w-11 h-11 shrink-0 rounded-full flex items-center justify-center bg-white/15 text-white hover:bg-white/25 transition-colors"
    >
      {children}
    </button>
  );
}

/** One key and what it does, drawn the way a key looks. */
function Shortcut({ keys, label }: { keys: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5 text-[11px] text-white/60 whitespace-nowrap">
      <kbd className="px-1.5 py-0.5 rounded border border-white/25 bg-white/10 font-mono-data text-[10px] text-white/85">
        {keys}
      </kbd>
      {label}
    </span>
  );
}

export default function TheaterCallStage({ onExit }: { onExit: () => void }) {
  const { users, currentUser, videoCallState } = useRoom();
  const rootRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);

  const [fullscreen, setFullscreen] = useState(false);
  const [barHeight, setBarHeight] = useState(BOTTOM_BAR_FALLBACK);
  // The clock stops while the bar has something open on it: reading a menu
  // without moving the mouse would otherwise fade the menu out mid-read.
  const [menuUp, setMenuUp] = useState(false);
  const { visible, reveal } = useIdleChrome(IDLE_MS, menuUp);

  const inCall = users.filter((u) => u.inCall && u.userId !== currentUser?.userId);
  const headcount = inCall.length + (videoCallState.inCall ? 1 : 0);
  const presenter = inCall.find((u) => u.screenSharing);

  // The bar is measured rather than assumed: it grows a button on a phone-shaped
  // window and loses the pop-out one where the browser has no picture-in-picture,
  // and the stage needs the real number to park the self-view above it.
  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const measure = () => setBarHeight(Math.round(el.getBoundingClientRect().height) + 24);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Real full screen, not merely "fills the room area". The element rather than
  // the document, so the call is what expands and everything else is left out.
  const toggleFullscreen = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void el.requestFullscreen?.().catch(() => {});
  }, []);

  // Driven by the event, not by our own click: full screen can also be left
  // with Esc or from browser chrome we don't own, and the button has to agree.
  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  // Going back to the room from full screen has to come out of full screen
  // first, or the browser is left showing a full-screen element that no longer
  // has the call in it.
  const leaveTheater = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    onExit();
  }, [onExit]);

  // `f` toggles full screen. The mic and camera shortcuts are bound at room
  // level so they work from any tab; this one belongs to the surface that has
  // somewhere to expand into.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'f' || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || el?.isContentEditable) return;
      e.preventDefault();
      toggleFullscreen();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleFullscreen]);

  return (
    <div
      ref={rootRef}
      onPointerMove={reveal}
      onPointerDown={reveal}
      // The cursor goes with the controls. A pointer parked over someone's face
      // for the length of a film is the one piece of chrome that cannot be
      // faded, only removed.
      className={`relative h-full w-full bg-black overflow-hidden ${visible ? '' : 'cursor-none'}`}
    >
      <CallStage immersive bottomInset={barHeight} chromeVisible={visible} onInteract={reveal} />

      {/* Scrims, for the same reason the phone has them: white type over an
          unknown frame is only legible with something behind it. */}
      <div
        aria-hidden
        className={`absolute inset-x-0 top-0 h-24 z-10 pointer-events-none bg-gradient-to-b from-black/55 to-transparent transition-opacity duration-300 ${
          visible ? 'opacity-100' : 'opacity-0'
        }`}
      />
      <div
        aria-hidden
        className={`absolute inset-x-0 bottom-0 h-36 z-10 pointer-events-none bg-gradient-to-t from-black/60 to-transparent transition-opacity duration-300 ${
          visible ? 'opacity-100' : 'opacity-0'
        }`}
      />

      {/* Top bar: who is here, what is happening, and the two ways out. */}
      <div
        className={`absolute inset-x-0 top-0 z-30 flex items-start justify-between gap-4 px-5 py-4 transition-all duration-300 ${
          visible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-2 pointer-events-none'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/45 backdrop-blur-sm text-xs font-semibold text-white">
            <Users size={13} />
            <span className="font-mono-data">{headcount}</span>
          </span>
          {presenter && (
            <span className="truncate px-2.5 py-1 rounded-full bg-primary/20 text-xs font-medium text-primary">
              <AppleEmojiText text={presenter.username} size={12} /> is presenting
            </span>
          )}
        </div>

        {/* The keyboard, said out loud. It fades with the chrome, so it is
            there the first few times and gone once nobody is looking. */}
        <div className="hidden lg:flex items-center gap-4">
          <Shortcut keys="Ctrl D" label="Mic" />
          <Shortcut keys="Ctrl E" label="Camera" />
          <Shortcut keys="Space" label="Hold to talk" />
          <Shortcut keys="F" label="Full screen" />
        </div>
      </div>

      {/* Bottom bar: the call's own controls, plus the two that belong to this
          surface rather than to the call. */}
      <div
        className={`absolute inset-x-0 bottom-0 z-30 flex justify-center px-4 pb-6 transition-all duration-300 ${
          visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4 pointer-events-none'
        }`}
      >
        <div ref={barRef}>
          <CallControls variant="floating" onInteract={reveal} onOverlayOpenChange={setMenuUp}>
            <SurfaceButton
              onClick={toggleFullscreen}
              title={fullscreen ? 'Leave full screen (F)' : 'Full screen (F)'}
            >
              {fullscreen ? <Minimize size={19} /> : <Maximize size={19} />}
            </SurfaceButton>
            <SurfaceButton onClick={leaveTheater} title="Back to the room (Esc)">
              <Minimize2 size={19} />
            </SurfaceButton>
          </CallControls>
        </div>
      </div>
    </div>
  );
}
