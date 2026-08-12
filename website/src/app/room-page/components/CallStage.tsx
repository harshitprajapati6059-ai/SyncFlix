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
import { useRoom } from '@/context/RoomContext';
import {
  FlipCameraButton,
  LocalTile,
  ReactionOverlay,
  RemoteTile,
  type TileVariant,
} from './VideoCallTiles';

/** Breathing room between the floating self-view and the edge of the stage. */
const SELF_MARGIN = 12;
/** How far a finger travels before it counts as a drag rather than a tap. */
const DRAG_SLOP = 6;
/** Below this a tile has stopped being a face, so the grid starts scrolling instead. */
const MIN_CELL_H = 96;
const MIN_CELL_W = 124;
/** Widest a surface can be and still be treated as a narrow column. */
const WIDE_STAGE = 880;

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), Math.max(min, max));

interface Point {
  x: number;
  y: number;
}

interface Size {
  width: number;
  height: number;
}

/**
 * The element's own box, kept up to date.
 *
 * Read before paint so the first frame is already laid out - a grid that has to
 * wait for an effect to learn its size would flash a one-column stack first.
 * The observer is taken from the element's own window because this component
 * also renders inside the picture-in-picture document, which is a different one.
 */
function useElementSize(ref: React.RefObject<HTMLElement | null>): Size {
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const { width, height } = el.getBoundingClientRect();
      setSize((prev) =>
        Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
          ? prev
          : { width, height }
      );
    };
    measure();
    const Observer = el.ownerDocument.defaultView?.ResizeObserver ?? window.ResizeObserver;
    if (!Observer) return;
    const observer = new Observer(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  return size;
}

interface Grid {
  cols: number;
  rows: number;
  cellW: number;
  cellH: number;
}

/**
 * The arrangement that shows the most of each person.
 *
 * Every column count is tried and scored on the area of one cell, discounted by
 * how much of a `targetAspect` frame survives being cropped into a cell of that
 * shape. Area alone would stack four people into one tall column on a phone -
 * technically the largest cells, but four letterbox slits. The discount is a
 * square root because cropping the sides off a face costs less than halving it.
 */
function bestGrid(
  count: number,
  width: number,
  height: number,
  gap: number,
  targetAspect: number
): Grid {
  let best: Grid = { cols: 1, rows: count, cellW: width, cellH: height / count };
  let bestScore = -1;

  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const cellW = (width - gap * (cols - 1)) / cols;
    const cellH = (height - gap * (rows - 1)) / rows;
    if (cellW <= 0 || cellH <= 0) continue;
    const aspect = cellW / cellH;
    const kept = Math.min(aspect, targetAspect) / Math.max(aspect, targetAspect);
    const score = cellW * cellH * Math.sqrt(kept);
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
  stageSize: Size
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
  }, [active, bounds, stageSize.width, stageSize.height]);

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
    if (!moved) return;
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

  return {
    pos,
    dragging,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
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
  /** Called when something on the stage is touched, so a host can keep its controls up. */
  onInteract?: () => void;
}

export default function CallStage({
  immersive = false,
  bottomInset = 12,
  chromeVisible = true,
  showFlipOnSelf = false,
  onInteract,
}: CallStageProps) {
  const { users, currentUser, remoteStreams, videoCallState, pinnedUserId, callReactions } =
    useRoom();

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

  // What the stage is for, in priority order: someone you pinned, then whoever
  // is putting a screen up - the thing everyone came to look at - and finally a
  // one-to-one call, where the other person *is* the call.
  const pinnedUser = pinnedUserId ? remotes.find((u) => u.userId === pinnedUserId) : undefined;
  const sharingUser = remotes.find((u) => u.screenSharing);
  const spotlight = pinnedUser ?? sharingUser ?? (remotes.length === 1 ? remotes[0] : undefined);
  const strip = spotlight ? remotes.filter((u) => u.userId !== spotlight.userId) : [];

  // Your camera floats over the person on the stage. In the grid it is a tile
  // like everyone else's, which is the point of a grid: nobody is covering
  // anybody. Alone, it *is* the stage.
  const selfFloats = Boolean(spotlight);
  const { pos, dragging, handlers } = useCornerDrag(
    stageRef,
    selfRef,
    selfFloats,
    bottomInset,
    size
  );

  const portraitStage = height > width;
  const wide = width >= WIDE_STAGE && width > height;
  const gap = immersive ? 6 : 8;
  const pad = immersive ? 6 : 10;

  const remoteTile = (
    u: (typeof remotes)[number],
    props: { variant?: TileVariant; aspectClass?: string }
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
      {...props}
    />
  );

  // ─── Solo ────────────────────────────────────────────────────────────────
  // Nobody else yet - your own camera is the whole surface, as it is in the
  // moment before anyone picks up.
  const soloBody = () => (
    <>
      {immersive ? (
        <LocalTile variant="stage" onAspectChange={handleLocalAspect} />
      ) : (
        <div className="h-full w-full p-2.5">
          <LocalTile variant="fill" onAspectChange={handleLocalAspect} />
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

  const spotlightBody = () => {
    if (!spotlight) return null;
    const tile = remoteTile(spotlight, { variant: spotlightFullBleed ? 'stage' : 'fill' });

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
      <LocalTile key="stage-self" variant="fill" />,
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

    return (
      <div
        className="h-full w-full grid"
        style={{
          gridTemplateColumns: `repeat(${grid.cols * 2}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${grid.rows}, minmax(0, 1fr))`,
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

  // The floating self-view, cut to the shape of the frame the camera is
  // actually sending rather than to an assumed one.
  //
  // Assuming it was the guaranteed way to be wrong: a phone asked for a
  // portrait capture often answers with a landscape frame, and a 9:16 box with a
  // 16:9 picture in it is either black down both sides or - cropped to fill -
  // magnified onto the middle of a face. Sized from the measurement, the
  // picture fills the box exactly and neither happens. Until the first frame is
  // decoded, the surface's own orientation is the better guess.
  const selfAspect = localAspect ?? (portraitStage ? 9 / 16 : 16 / 9);
  const selfMaxH = Math.max(72, height * 0.34);
  let selfW = clamp(width * (portraitStage ? 0.3 : 0.19), 84, portraitStage ? 152 : 208);
  let selfH = selfW / selfAspect;
  // The height cap takes the width down with it - the whole point is that the
  // box and the picture are the same shape.
  if (selfH > selfMaxH) {
    selfH = selfMaxH;
    selfW = selfMaxH * selfAspect;
  }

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
          Only ever a preview, so it is the one thing allowed to cover someone. */}
      {selfFloats && width > 0 && (
        <div
          ref={selfRef}
          {...handlers}
          onClick={(e) => e.stopPropagation()}
          style={{
            width: selfW,
            height: selfH,
            ...(pos ? { left: pos.x, top: pos.y } : { right: SELF_MARGIN, bottom: bottomInset }),
          }}
          className={`absolute z-20 rounded-2xl overflow-hidden shadow-xl shadow-black/40 ring-1 ring-white/15 touch-none select-none ${
            dragging ? 'cursor-grabbing' : 'cursor-grab transition-[left,top] duration-200 ease-out'
          }`}
        >
          <LocalTile variant="stage" onAspectChange={handleLocalAspect} />
          {/* Flipping the camera lives on the preview it changes, where Meet
              puts it too. Only where the control bar has no room for it. */}
          {showFlipOnSelf && (
            <FlipCameraButton
              className="absolute bottom-1.5 right-1.5 w-8 h-8"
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
          {spotlight.screenSharing ? `${spotlight.username} is presenting` : spotlight.username}
        </span>
      )}
    </div>
  );
}
