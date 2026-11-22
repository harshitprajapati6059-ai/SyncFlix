'use client';

/**
 * The call surface, laid out the way Google Meet lays one out.
 *
 * Meet's trick is that there is no single grid that shrinks. The arrangement is
 * chosen from the headcount, and then sized to the box it has been given:
 *
 *   alone            your own camera fills the surface; there is nothing else
 *   one other        they take the whole surface, you become a floating tile
 *   three or more    equal tiles for everyone, you included, nothing floating
 *   pinned/presenting  that person takes the surface, the rest become a strip
 *
 * The grid itself is picked by measurement rather than by breakpoint: for each
 * possible column count we work out how big a tile would end up and keep the
 * arrangement that shows the most of each person (see `bestGrid`). That is what
 * makes four people land as four squares on an iPad, four wide 16:9 tiles on a
 * monitor, and a 2x2 on a phone, without any of those being written down.
 *
 * Measuring the container - not the window - is what lets the same component be
 * the phone's full screen, the desktop sidebar's 320px rail, the maximised call
 * and the picture-in-picture window, all of which are different sizes at the
 * same moment and two of which are not even in this document.
 */

import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';
import { useRoom } from '@/context/RoomContext';
import { useElementSize, type Size } from '@/hooks/useElementSize';
import { useSpeaking } from '@/hooks/useSpeaking';
import {
  FlipCameraButton,
  LocalTile,
  ReactionOverlay,
  RemoteTile,
  type TileVariant,
} from './VideoCallTiles';
import { AppleEmojiText } from '@/components/AppleEmoji';

/** Breathing room between the floating self-view and the edge of the stage. */
const SELF_MARGIN = 12;
/** How far a finger travels before it counts as a drag rather than a tap. */
const DRAG_SLOP = 6;
/** Below this a tile has stopped being a face, so the grid starts scrolling instead. */
const MIN_CELL_H = 96;
const MIN_CELL_W = 124;
/** Widest a surface can be and still be treated as a narrow column. */
const WIDE_STAGE = 880;
/**
 * The easing everything on the stage moves with.
 *
 * A single overshoot-free ease-out, used for the self-view growing, the corner
 * snap and the tile transitions alike, so the surface reads as one thing
 * settling rather than four separate animations that happen to be running.
 */
const MOTION = 'cubic-bezier(0.22, 1, 0.36, 1)';

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), Math.max(min, max));

interface Point {
  x: number;
  y: number;
}

interface Grid {
  cols: number;
  rows: number;
  cellW: number;
  cellH: number;
}

/**
 * How far a cell may be from the shape a face wants before the grid refuses to
 * stretch it any further and leaves the space empty instead.
 *
 * Deliberately the same number as the fit rule's `MAX_COVER_ZOOM`, because they
 * are the same question asked at the two ends of the same problem. A cell inside
 * this band can be filled by cropping and nobody notices; a cell outside it
 * cannot, so the tile letterboxes and the stretch bought nothing but bars. Once
 * the grid refuses to leave the band, the two rules agree by construction: every
 * cell it produces is one the frame can fill.
 *
 * With the phone's square target that band is 0.71 to 1.4, which is exactly the
 * span from a portrait 3:4 capture to a landscape 4:3 one - the two shapes a
 * camera actually sends.
 */
const MAX_CELL_SKEW = 1.4;

/**
 * The arrangement that shows the most of each person.
 *
 * Every column count is tried, the cell it would produce is pulled back inside
 * the band above, and the one with the largest cell left over wins. Two things
 * fall out of that:
 *
 * A tall phone stops slicing people into letterbox bands. Four people on a
 * 9:19.5 screen divide into four full-width strips almost twice as wide as they
 * are tall; trimmed to the band they become four cells with dead space down
 * each side, which is space nobody was seeing anything in anyway.
 *
 * And the arrangement stays chosen by measurement rather than by breakpoint -
 * four people land as four squares on an iPad, four wide 16:9 tiles on a
 * monitor, and a stack on a phone, without any of those being written down.
 */
function bestGrid(
  count: number,
  width: number,
  height: number,
  gap: number,
  targetAspect: number
): Grid {
  const minAspect = targetAspect / MAX_CELL_SKEW;
  const maxAspect = targetAspect * MAX_CELL_SKEW;
  let best: Grid = { cols: 1, rows: count, cellW: width, cellH: height / count };
  let bestScore = -1;

  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const slotW = (width - gap * (cols - 1)) / cols;
    const slotH = (height - gap * (rows - 1)) / rows;
    if (slotW <= 0 || slotH <= 0) continue;
    // Shrink the cell inside its slot until it is back in the band - never grow
    // it, which would put the tiles back on top of each other.
    const aspect = slotW / slotH;
    const cellW = aspect > maxAspect ? slotH * maxAspect : slotW;
    const cellH = aspect < minAspect ? slotW / minAspect : slotH;
    const score = cellW * cellH;
    if (score > bestScore) {
      bestScore = score;
      best = { cols, rows, cellW, cellH };
    }
  }

  return best;
}

/**
 * Drag the self-view around the stage, snapping to the nearest corner on release.
 *
 * Positions are pixels inside the stage rather than a corner name, so the tile
 * tracks the finger exactly; the corner only re-asserts itself once you let go.
 * Clamping is re-derived from live measurements on every move, and again
 * whenever the stage is re-measured, which is what keeps the tile on screen when
 * the phone is rotated or the window is dragged narrower.
 */
function useCornerDrag(
  stageRef: React.RefObject<HTMLDivElement | null>,
  tileRef: React.RefObject<HTMLDivElement | null>,
  /** False while there is no floating tile to place - nothing to measure yet. */
  active: boolean,
  /** Space at the bottom the tile must stay clear of, e.g. the control bar. */
  bottomInset: number,
  stageSize: Size,
  /**
   * A press that ended without travelling. The same gesture cannot be both, so
   * the drag is what decides which it was: it already knows whether the finger
   * moved past the slop, and the caller would have to re-derive it.
   */
  onTap: () => void,
  /**
   * Changes whenever the tile itself is resized, so the corner it is parked in
   * is re-clamped - a tile that doubles in size while resting in the bottom
   * corner would otherwise hang off two edges of the stage.
   */
  tileKey: unknown
) {
  const [pos, setPos] = useState<Point | null>(null);
  const [dragging, setDragging] = useState(false);
  const grab = useRef<{
    pointerX: number;
    pointerY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);

  const bounds = useCallback(() => {
    const stage = stageRef.current?.getBoundingClientRect();
    const tile = tileRef.current?.getBoundingClientRect();
    if (!stage || !tile || !stage.height) return null;
    return {
      minX: SELF_MARGIN,
      minY: SELF_MARGIN,
      maxX: stage.width - tile.width - SELF_MARGIN,
      // The lowest it may rest is clear of the controls, not the surface edge.
      maxY: stage.height - tile.height - bottomInset,
    };
  }, [stageRef, tileRef, bottomInset]);

  // Resting place before it has ever been dragged: bottom-right, above the
  // controls. Laid out before paint so the tile never flashes in the corner it
  // is not in - and re-run when the tile appears, since the first person joining
  // is what brings it into existence to be measured. Re-clamped on every resize,
  // where a tile parked in a corner can end up outside the new box.
  useLayoutEffect(() => {
    if (!active) {
      setPos(null);
      return;
    }
    const b = bounds();
    if (!b) return;
    setPos((prev) =>
      prev
        ? { x: clamp(prev.x, b.minX, b.maxX), y: clamp(prev.y, b.minY, b.maxY) }
        : { x: b.maxX, y: b.maxY }
    );
  }, [active, bounds, stageSize.width, stageSize.height, tileKey]);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pos) return;
    grab.current = {
      pointerX: e.clientX,
      pointerY: e.clientY,
      originX: pos.x,
      originY: pos.y,
      moved: false,
    };
  };

  /**
   * Nothing happens until the finger has actually travelled. Capturing the
   * pointer on touch-down instead would swallow the tap that the button drawn
   * on top of the tile is waiting for - a captured pointer retargets its click
   * to the capturing element.
   */
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = grab.current;
    const b = bounds();
    if (!start || !b) return;
    const dx = e.clientX - start.pointerX;
    const dy = e.clientY - start.pointerY;
    if (!start.moved) {
      if (Math.hypot(dx, dy) < DRAG_SLOP) return;
      start.moved = true;
      e.currentTarget.setPointerCapture?.(e.pointerId);
      setDragging(true);
    }
    setPos({
      x: clamp(start.originX + dx, b.minX, b.maxX),
      y: clamp(start.originY + dy, b.minY, b.maxY),
    });
  };

  const onPointerUp = () => {
    const moved = grab.current?.moved;
    grab.current = null;
    if (!moved) {
      onTap();
      return;
    }
    setDragging(false);
    const b = bounds();
    if (!b) return;
    setPos((prev) => {
      if (!prev) return prev;
      const midX = (b.minX + b.maxX) / 2;
      const midY = (b.minY + b.maxY) / 2;
      return { x: prev.x < midX ? b.minX : b.maxX, y: prev.y < midY ? b.minY : b.maxY };
    });
  };

  // A cancelled pointer is not a tap - the browser took the gesture away (a
  // scroll took over, the window lost focus), and growing the self-view because
  // of it would be the one thing the user did not ask for.
  const onPointerCancel = () => {
    grab.current = null;
    setDragging(false);
  };

  return {
    pos,
    dragging,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
    },
  };
}

interface CallStageProps {
  /**
   * Full-bleed treatment: black ground, tighter gaps, the spotlight running
   * edge to edge. This is the phone's whole screen and the maximised call; the
   * sidebar and the picture-in-picture window are not immersive.
   */
  immersive?: boolean;
  /**
   * Space at the bottom that the floating self-view, the strip and the labels
   * must stay clear of. Surfaces whose controls sit in their own bar below the
   * stage need almost none; surfaces whose controls float over the video need
   * the height of that bar.
   */
  bottomInset?: number;
  /** False while the host has hidden its controls - the strip and labels go with them. */
  chromeVisible?: boolean;
  /**
   * Draw the flip-camera button on the self-view. For surfaces whose control
   * bar has no room for one - anywhere else it would be the second button on
   * screen doing the same job.
   */
  showFlipOnSelf?: boolean;
  /**
   * Size the floating self-view generously.
   *
   * For the sidebar docked beside a film, which is the one surface where the
   * default is wrong twice over. It is narrow, so a fraction tuned for a phone
   * comes out around 115px - a thumbnail you cannot read your own framing in;
   * and it is the only surface with nowhere else to show you yourself, since
   * everything that would have (the maximised call, picture-in-picture) belongs
   * to a room tab that has stood down.
   */
  prominentSelf?: boolean;
  /** Called when something on the stage is touched, so a host can keep its controls up. */
  onInteract?: () => void;
}

export default function CallStage({
  immersive = false,
  bottomInset = 12,
  chromeVisible = true,
  showFlipOnSelf = false,
  prominentSelf = false,
  onInteract,
}: CallStageProps) {
  const {
    users,
    currentUser,
    remoteStreams,
    videoCallState,
    pinnedUserId,
    callReactions,
    getLocalCallStream,
  } = useRoom();

  const stageRef = useRef<HTMLDivElement>(null);
  const selfRef = useRef<HTMLDivElement>(null);
  const size = useElementSize(stageRef);
  const { width, height } = size;

  // The shape of our own capture, as measured off the decoded frame. Only the
  // floating self-view uses it - see where it is sized, below.
  const [localAspect, setLocalAspect] = useState<number | null>(null);
  const handleLocalAspect = useCallback((aspect: number) => {
    setLocalAspect((prev) => (prev !== null && Math.abs(prev - aspect) < 0.01 ? prev : aspect));
  }, []);

  const remotes = useMemo(
    () => users.filter((u) => u.inCall && u.userId !== currentUser?.userId),
    [users, currentUser?.userId]
  );

  // Who is talking. Keyed by user id, plus our own stream under a key no user
  // id can collide with, so one meter covers the whole call.
  const speakingStreams = useMemo(() => {
    const map: Record<string, MediaStream | null> = { self: getLocalCallStream() };
    remotes.forEach((u) => {
      map[u.userId] = remoteStreams[u.userId] ?? null;
    });
    return map;
    // remoteStreams is replaced wholesale when a peer's stream arrives, so its
    // identity is the signal; videoCallState.inCall covers our own arriving.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remotes, remoteStreams, videoCallState.inCall, videoCallState.mediaEpoch]);
  const speaking = useSpeaking(speakingStreams, videoCallState.inCall);
  // Nobody is told they are talking while their own mic is off - the meter
  // still hears the room through a muted track's last moments, and a ring that
  // lights while you are muted is precisely the wrong thing to tell you.
  const selfSpeaking = speaking.self && videoCallState.micOn;

  // What the stage is for, in priority order: someone you pinned, then whoever
  // is putting a screen up - the thing everyone came to look at - and finally a
  // one-to-one call, where the other person *is* the call.
  const pinnedUser = pinnedUserId ? remotes.find((u) => u.userId === pinnedUserId) : undefined;
  const sharingUser = remotes.find((u) => u.screenSharing);
  const spotlight = pinnedUser ?? sharingUser ?? (remotes.length === 1 ? remotes[0] : undefined);
  const strip = spotlight ? remotes.filter((u) => u.userId !== spotlight.userId) : [];

  /**
   * Tapped open, the self-view grows to about the size of a held phone.
   *
   * A floating preview is sized to be ignorable, which is right until the
   * moment you want to check something in it - your framing, what is behind
   * you, whether the back camera is pointed where you think it is. Every phone
   * call app answers that with the same gesture, so a tap on the tile grows it
   * and a second tap puts it back. It stays where it was parked either way: the
   * corner is where you left it, and having it jump across the screen to grow
   * would be the app deciding it knows better.
   */
  const [selfExpanded, setSelfExpanded] = useState(false);

  const portraitStage = height > width;
  const wide = width >= WIDE_STAGE && width > height;
  const gap = immersive ? 6 : 8;
  const pad = immersive ? 6 : 10;

  // ─── Spotlight shape ─────────────────────────────────────────────────────
  // One person takes the surface and everyone else shrinks to a strip.
  //
  // A wide surface gives the strip a column of its own down the side, which is
  // where Meet puts it. Anywhere narrower it lies over the top edge instead:
  // taking a column out of a phone would leave the spotlight too thin to be
  // worth having - and on a surface with its own scroll and its own control bar
  // (the sidebar, picture-in-picture) it sits above in normal flow, covering
  // nobody.
  const stripBeside = Boolean(spotlight) && strip.length > 0 && wide;
  // Edge to edge, no border, no label of its own - only where the surface has
  // been given over to the call entirely.
  const spotlightFullBleed = Boolean(spotlight) && immersive && !stripBeside;

  // Your camera floats over the person on the stage. In the grid it is a tile
  // like everyone else's, which is the point of a grid: nobody is covering
  // anybody. Alone, it *is* the stage.
  //
  // And where the strip has a column of its own - a wide desktop - it goes in
  // the strip instead, at the top. There is no longer anything to be gained by
  // floating: the column is right there, it is already the place the eye looks
  // for everyone who isn't on the stage, and a tile floating over its bottom
  // corner would be covering the strip rather than the spotlight.
  const selfInStrip = stripBeside;
  const selfFloats = Boolean(spotlight) && !selfInStrip;
  // Collapse it whenever it stops floating, so it never comes back expanded
  // from a call three people ago, or from the last time the window was wide.
  if (!selfFloats && selfExpanded) setSelfExpanded(false);

  // ─── The floating self-view's box ────────────────────────────────────────
  //
  // Cut to the shape of the frame the camera is actually sending rather than to
  // an assumed one. Assuming it was the guaranteed way to be wrong: what a
  // camera is asked for and what it hands back are routinely different shapes,
  // and a 9:16 box with a 16:9 picture in it is either black down both sides
  // or - cropped to fill - magnified onto the middle of a face. Sized from the
  // measurement, the picture fills the box exactly and neither happens. Until
  // the first frame is decoded, the surface's own orientation is the better
  // guess.
  const selfAspect = localAspect ?? (portraitStage ? 9 / 16 : 16 / 9);
  // Collapsed, it is sized to be ignorable; expanded, to be looked at - about
  // the size a phone is held at, and still leaving most of the person you are
  // talking to visible behind it.
  //
  // A prominent self-view is the same two shapes moved up a band - see
  // `prominentSelf`. Still a fraction rather than a floor, because the sidebar
  // is resizable from 300px to 640px and a floor generous at 380 would be more
  // than half the surface at 300.
  const selfShape = selfExpanded
    ? {
        frac: prominentSelf ? 0.78 : portraitStage ? 0.62 : 0.34,
        min: prominentSelf ? 200 : 150,
        max: prominentSelf ? 380 : portraitStage ? 320 : 440,
        heightFrac: prominentSelf ? 0.58 : 0.6,
      }
    : {
        frac: prominentSelf ? 0.46 : portraitStage ? 0.3 : 0.19,
        min: prominentSelf ? 132 : 84,
        max: prominentSelf ? 240 : portraitStage ? 152 : 208,
        heightFrac: 0.34,
      };

  let selfW = Math.min(
    clamp(width * selfShape.frac, selfShape.min, selfShape.max),
    Math.max(64, width - SELF_MARGIN * 2)
  );
  let selfH = selfW / selfAspect;
  // The height cap takes the width down with it - the whole point is that the
  // box and the picture are the same shape.
  const selfMaxH = Math.max(72, height * selfShape.heightFrac);
  if (selfH > selfMaxH) {
    selfH = selfMaxH;
    selfW = selfMaxH * selfAspect;
  }

  const onSelfTap = useCallback(() => {
    onInteract?.();
    setSelfExpanded((open) => !open);
  }, [onInteract]);

  const { pos, dragging, handlers } = useCornerDrag(
    stageRef,
    selfRef,
    selfFloats,
    bottomInset,
    size,
    onSelfTap,
    `${Math.round(selfW)}x${Math.round(selfH)}`
  );

  const remoteTile = (
    u: (typeof remotes)[number],
    props: { variant?: TileVariant; aspectClass?: string; backdrop?: boolean }
  ) => (
    <RemoteTile
      key={`stage-${u.userId}`}
      userId={u.userId}
      username={u.username}
      cameraOn={u.cameraOn}
      micOn={u.micOn}
      screenSharing={u.screenSharing}
      stream={remoteStreams[u.userId]}
      connectionStatus={videoCallState.peers[u.userId]}
      speaking={Boolean(speaking[u.userId]) && u.micOn !== false}
      {...props}
    />
  );

  // ─── Solo ────────────────────────────────────────────────────────────────
  // Nobody else yet - your own camera is the whole surface, as it is in the
  // moment before anyone picks up.
  const soloBody = () => (
    <>
      {immersive ? (
        <LocalTile variant="stage" onAspectChange={handleLocalAspect} backdrop />
      ) : (
        <div className="h-full w-full p-2.5">
          <LocalTile variant="fill" onAspectChange={handleLocalAspect} backdrop />
        </div>
      )}
      <div
        className={`absolute inset-x-0 flex justify-center pointer-events-none transition-opacity duration-200 ${
          chromeVisible ? 'opacity-100' : 'opacity-0'
        }`}
        style={{ top: pad + 10 }}
      >
        <span className="px-3 py-1.5 rounded-full bg-black/55 text-[11px] font-medium text-white">
          You’re the only one here
        </span>
      </div>
      {/* The self-view is the whole surface here, so the flip sits on the
          surface rather than on a tile, clear of the controls. */}
      {showFlipOnSelf && (
        <div className="absolute right-4" style={{ bottom: bottomInset }}>
          <FlipCameraButton className="w-11 h-11" iconSize={18} onInteract={onInteract} />
        </div>
      )}
    </>
  );

  // ─── Spotlight ───────────────────────────────────────────────────────────
  // One person takes the surface and everyone else shrinks to a strip. Which
  // shape that strip takes was decided above, next to where the self-view found
  // out whether it is joining it.
  const spotlightBody = () => {
    if (!spotlight) return null;
    // The spotlight is the one tile that gets the blurred fill: it is the only
    // one big enough for bars to be worth avoiding, and the only one there is
    // ever exactly one of, which is what keeps the cost of the blur bounded.
    const tile = remoteTile(spotlight, {
      variant: spotlightFullBleed ? 'stage' : 'fill',
      backdrop: true,
    });

    if (strip.length === 0) {
      return spotlightFullBleed ? tile : <div className="h-full w-full p-2.5">{tile}</div>;
    }

    if (spotlightFullBleed) {
      return (
        <>
          {tile}
          <div
            className={`absolute top-0 inset-x-0 flex gap-2 px-3 pt-3 pb-1 overflow-x-auto scrollbar-none transition-opacity duration-200 ${
              chromeVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
            }`}
          >
            {strip.map((u) => (
              <div key={`strip-${u.userId}`} className="w-20 shrink-0">
                {remoteTile(u, { aspectClass: 'aspect-[3/4]' })}
              </div>
            ))}
          </div>
        </>
      );
    }

    return (
      <div
        className={`h-full w-full flex gap-2 ${immersive ? 'p-1.5' : 'p-2.5'} ${
          stripBeside ? 'flex-row' : 'flex-col'
        }`}
      >
        <div className="min-w-0 min-h-0 flex-1">{tile}</div>
        <div
          className={`shrink-0 flex gap-2 scrollbar-thin ${
            stripBeside ? 'w-44 flex-col overflow-y-auto' : 'h-20 overflow-x-auto'
          }`}
        >
          {/* You go at the top of the column, where a strip is a list of
              everyone not on the stage and leaving yourself out of it would be
              the one gap in that list. */}
          {selfInStrip && (
            <div className="shrink-0 aspect-video w-full">
              <LocalTile
                variant="fill"
                onAspectChange={handleLocalAspect}
                speaking={selfSpeaking}
              />
            </div>
          )}
          {strip.map((u) => (
            <div
              key={`strip-${u.userId}`}
              className={`shrink-0 aspect-video ${stripBeside ? 'w-full' : 'h-full'}`}
            >
              {remoteTile(u, { variant: 'fill' })}
            </div>
          ))}
        </div>
      </div>
    );
  };

  // ─── Grid ────────────────────────────────────────────────────────────────
  // Equal tiles for everyone, you included. Sized to the surface so that the
  // whole call is visible at once; past the point where that would leave faces
  // smaller than a thumbnail it becomes a scrolling column of tiles instead.
  const gridBody = () => {
    const count = remotes.length + 1;
    const inner = { w: Math.max(0, width - pad * 2), h: Math.max(0, height - pad * 2) };
    // What shape a tile wants to be. A wide surface can afford the 16:9 a webcam
    // actually sends; a tall narrow one cannot, and square is the shape that
    // treats both kinds of source fairly - it crops the sides off a landscape
    // webcam and the top off a phone held upright, and leaves the face in each.
    const grid = bestGrid(count, inner.w, inner.h, gap, portraitStage ? 1 : 16 / 9);
    const overflows = grid.cellH < MIN_CELL_H || grid.cellW < MIN_CELL_W;

    const tiles = [
      <LocalTile key="stage-self" variant="fill" speaking={selfSpeaking} />,
      ...remotes.map((u) => remoteTile(u, { variant: 'fill' })),
    ];

    if (overflows) {
      // Too many to fit: fixed-size tiles in as many columns as the width
      // affords, scrolling. Padded at the foot so the last row clears controls
      // that float over the stage.
      const cols = clamp(Math.floor((inner.w + gap) / (MIN_CELL_W + gap)), 1, 4);
      return (
        <div className="h-full w-full overflow-y-auto scrollbar-thin">
          <div
            className="grid"
            style={{
              gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
              gap,
              padding: pad,
              paddingBottom: pad + bottomInset,
            }}
          >
            {tiles.map((tile, i) => (
              <div key={`cell-${i}`} className={portraitStage ? 'aspect-square' : 'aspect-video'}>
                {tile}
              </div>
            ))}
          </div>
        </div>
      );
    }

    // Each tile spans two tracks so that a last row with an odd tile left over
    // can be centred on a half-column offset instead of hanging to one side.
    const leftover = count % grid.cols || grid.cols;
    const lastRowStart = count - leftover;
    const offset = grid.cols - leftover + 1;

    // Tracks are the cell size bestGrid settled on rather than a share of the
    // surface, and the whole block is centred in what's left. This is where the
    // grid's refusal to stretch becomes visible: the dead space it declined to
    // fill ends up split evenly around the tiles instead of inside them.
    return (
      <div
        className="h-full w-full grid justify-center content-center"
        style={{
          // Half-tracks, minus the gap that will be drawn between them: a tile
          // spans two of these plus the gap in the middle, which comes back out
          // to exactly cellW.
          gridTemplateColumns: `repeat(${grid.cols * 2}, ${Math.max(0, (grid.cellW - gap) / 2)}px)`,
          gridTemplateRows: `repeat(${grid.rows}, ${grid.cellH}px)`,
          gap,
          padding: pad,
        }}
      >
        {tiles.map((tile, i) => (
          <div
            key={`cell-${i}`}
            className="min-w-0 min-h-0"
            style={{
              gridColumn: `${i === lastRowStart && leftover !== grid.cols ? offset : 'auto'} / span 2`,
            }}
          >
            {tile}
          </div>
        ))}
      </div>
    );
  };

  const body = spotlight ? spotlightBody() : remotes.length === 0 ? soloBody() : gridBody();

  return (
    <div
      ref={stageRef}
      className={`relative h-full w-full overflow-hidden ${immersive ? 'bg-black' : 'bg-background'}`}
    >
      {/* Nothing is laid out until the box has been measured; the first paint
          already has the real numbers, so this is only ever the SSR pass. */}
      {width > 0 && body}

      <ReactionOverlay reactions={callReactions} />

      {/* Your own camera, floating over whoever is on the stage - the
          arrangement that gives the person you're talking to the whole surface.
          Only ever a preview, so it is the one thing allowed to cover someone.

          Drag it anywhere, tap it to grow it. Both live on the same element and
          the same pointer sequence, which is why the drag decides between them
          (see useCornerDrag): a finger that travelled was a drag, one that
          didn't was a tap. */}
      {selfFloats && width > 0 && (
        <div
          ref={selfRef}
          {...handlers}
          onClick={(e) => e.stopPropagation()}
          role="button"
          tabIndex={0}
          aria-expanded={selfExpanded}
          aria-label={selfExpanded ? 'Shrink your camera' : 'Enlarge your camera'}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            onSelfTap();
          }}
          style={{
            width: selfW,
            height: selfH,
            ...(pos ? { left: pos.x, top: pos.y } : { right: SELF_MARGIN, bottom: bottomInset }),
            // While the finger is down the tile must track it exactly; a
            // transition on left/top would make it lag behind by its own
            // duration, which reads as the tile being stuck to treacle.
            transition: dragging
              ? `width 260ms ${MOTION}, height 260ms ${MOTION}`
              : `width 260ms ${MOTION}, height 260ms ${MOTION}, left 260ms ${MOTION}, top 260ms ${MOTION}`,
          }}
          className={`absolute z-20 rounded-2xl overflow-hidden shadow-xl shadow-black/40 ring-1 ring-white/15 touch-none select-none ${
            dragging ? 'cursor-grabbing scale-[1.03]' : 'cursor-grab'
          } ${selfSpeaking ? 'ring-2 ring-primary' : ''}`}
        >
          <LocalTile
            variant="stage"
            onAspectChange={handleLocalAspect}
            backdrop
            bare={!selfExpanded}
          />

          {/* The hint that this is a thing you can tap. It says which way the
              tap goes, so the gesture is discoverable without being explained. */}
          <span className="absolute top-1.5 left-1.5 w-6 h-6 rounded-full flex items-center justify-center bg-black/45 text-white/90 backdrop-blur-sm pointer-events-none">
            {selfExpanded ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
          </span>

          {/* Flipping the camera lives on the preview it changes, where Meet
              puts it too. Only where the control bar has no room for it. */}
          {showFlipOnSelf && (
            <FlipCameraButton
              className={`absolute bottom-1.5 right-1.5 ${selfExpanded ? 'w-10 h-10' : 'w-8 h-8'}`}
              iconSize={selfExpanded ? 16 : 14}
              onInteract={onInteract}
            />
          )}
        </div>
      )}

      {/* Who is on the stage. The full-bleed spotlight has no bar of its own to
          name them in, so the label is drawn here, above whatever the host has
          floating at the foot of the surface. */}
      {spotlightFullBleed && spotlight && (
        <span
          className={`absolute left-3 z-20 max-w-[70%] truncate px-2.5 py-1 rounded-lg bg-black/55 text-xs font-medium text-white transition-opacity duration-200 ${
            chromeVisible ? 'opacity-100' : 'opacity-0'
          }`}
          style={{ bottom: bottomInset }}
        >
          <AppleEmojiText text={spotlight.username} size={12} />
          {spotlight.screenSharing ? ' is presenting' : ''}
        </span>
      )}
    </div>
  );
}
