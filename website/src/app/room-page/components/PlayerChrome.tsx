'use client';

/**
 * The picture and the controls for a file that is playing.
 *
 * Laid out the way a modern product player is: the picture on top and a solid
 * control bar docked underneath it - not floating over it - so nothing ever
 * covers a subtitle or the bottom of the frame, and the controls are always
 * there to reach for. The timeline is cut into the file's chapters when it has
 * any, the chapter you are in is named on the bar, and quality and speed are
 * plain words ("1080p", "1×") you can click rather than icons to decode. Full
 * screen is the one place the bar floats, and fades, over the picture.
 *
 * This component owns what is on screen and nothing about the room. Every
 * action ends in a plain call on the <video> element (play, pause, a new
 * currentTime), and LocalFilePlayer's existing handlers on that element are
 * what turn a deliberate change into a PLAY / PAUSE / SEEK for everyone. So
 * nothing here can put the room out of step in a way the element itself could
 * not.
 *
 * Two inputs, two grammars:
 *   pointer  click plays/pauses, double-click is full screen, hovering the
 *            timeline previews a time (and its chapter)
 *   touch    a tap shows or hides the centre button, a double-tap on the left
 *            or right third skips 5 seconds (and keeps counting while you tap)
 *
 * A drag along the timeline seeks once, on release. Seeking continuously
 * would announce a SEEK to the whole room for every pixel of the drag.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Captions,
  CaptionsOff,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  Settings,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react';

/** What one arrow press or one double-tap moves by. */
export const SEEK_STEP = 5;
/** J / L. */
const SEEK_STEP_LONG = 10;
const VOLUME_STEP = 0.05;
/** In full screen the bar leaves this long after the last sign of life, while playing. */
const IDLE_MS = 2600;
/** Two taps closer together than this are a double-tap. */
const DOUBLE_TAP_MS = 280;
const VOLUME_KEY = 'syncflix_player_volume';
/** Gap between chapter segments on the timeline, in px. */
const SEGMENT_GAP = 3;

export const SPEED_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

export type ChromeMenuPage = 'quality' | 'speed';

type Flash =
  | { kind: 'seek'; side: 'left' | 'right'; seconds: number; id: number }
  | { kind: 'volume'; level: number; muted: boolean; id: number }
  | { kind: 'toggle'; playing: boolean; id: number }
  | { kind: 'speed'; rate: number; id: number };

interface Chapter {
  start: number;
  end: number;
  title: string;
}

interface Props {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  /** The player box: what goes full screen, and what "over the player" means. */
  wrapRef: React.RefObject<HTMLDivElement | null>;
  /** Changes when the <video> element is replaced, so listeners re-bind. */
  sourceKey: string;
  /** An overlay (an error, "tap to join") has the picture; the controls stand down. */
  suspended: boolean;
  /**
   * How much of a streamed file has arrived, one digit 0-9 per slice of the
   * timeline. Null for a file on this device, where the element's own
   * buffered ranges are the answer.
   */
  arrivalMap: string | null;
  /** The stream ran dry and is waiting on the host. */
  starved: boolean;
  speed: number;
  onSpeed: (rate: number) => void;
  /** Whether a subtitle track is showing, and whether any exists to show. */
  captionsOn: boolean;
  hasCaptions: boolean;
  onToggleCaptions: () => void;
  /** "1080p" and the like. Hidden when unknown. */
  qualityText: string | null;
  menuOpen: boolean;
  /** Open the settings menu: at its root, or straight at one of its pages. */
  onOpenMenu: (page?: ChromeMenuPage) => void;
  gearRef: React.RefObject<HTMLButtonElement | null>;
  /** The whole control bar. Clicks inside it are not "outside" the menu. */
  controlsRef: React.RefObject<HTMLDivElement | null>;
  /** The settings menu, drawn over the picture when open. */
  menu: React.ReactNode;
  /**
   * Said on the bar where the chapter name goes, when there is something more
   * pressing to say - "Host disconnected", "Buffering · 2.1 MB/s".
   */
  status?: React.ReactNode;
  /** The <video> and any overlays that belong over the picture. */
  children: React.ReactNode;
}

function isTyping(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) return el.type !== 'range';
  return (el as HTMLElement).isContentEditable === true;
}

function loadVolume(): { volume: number; muted: boolean } {
  try {
    const raw = JSON.parse(localStorage.getItem(VOLUME_KEY) ?? 'null') as {
      v?: number;
      m?: boolean;
    } | null;
    if (raw && typeof raw.v === 'number' && raw.v >= 0 && raw.v <= 1) {
      return { volume: raw.v, muted: raw.m === true };
    }
  } catch {
    /* private mode, or something else's value under our key */
  }
  return { volume: 1, muted: false };
}

/** "0:03", "12:40", "1:02:09" - the way a player shows time. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** The file's chapters, where the browser exposes any (a chapters track). */
function readChapters(el: HTMLVideoElement): Chapter[] {
  const out: Chapter[] = [];
  for (const track of Array.from(el.textTracks ?? [])) {
    if (track.kind !== 'chapters') continue;
    // Cues are only loaded for a track that is at least hidden.
    if (track.mode === 'disabled') track.mode = 'hidden';
    const cues = track.cues;
    if (!cues) continue;
    for (const cue of Array.from(cues)) {
      const text = (cue as VTTCue).text?.trim() ?? '';
      out.push({ start: cue.startTime, end: cue.endTime, title: text });
    }
    if (out.length) break;
  }
  return out.sort((a, b) => a.start - b.start);
}

function IconButton({
  label,
  onClick,
  children,
  active,
  buttonRef,
  expanded,
  className = '',
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  active?: boolean;
  buttonRef?: React.Ref<HTMLButtonElement>;
  expanded?: boolean;
  className?: string;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-expanded={expanded}
      className={`player-btn ${active ? 'text-primary' : 'text-white'} ${className}`}
    >
      {children}
    </button>
  );
}

export default function PlayerChrome({
  videoRef,
  wrapRef,
  sourceKey,
  suspended,
  arrivalMap,
  starved,
  speed,
  onSpeed,
  captionsOn,
  hasCaptions,
  onToggleCaptions,
  qualityText,
  menuOpen,
  onOpenMenu,
  gearRef,
  controlsRef,
  menu,
  status,
  children,
}: Props) {
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [pipSupported, setPipSupported] = useState(false);
  const [visible, setVisible] = useState(true);
  const [flash, setFlash] = useState<Flash | null>(null);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  /** Time under the pointer on the timeline, and where to draw its label. */
  const [hover, setHover] = useState<{ time: number; x: number } | null>(null);
  /** Position being dragged to. Shown in place of the real one until release. */
  const [scrub, setScrub] = useState<number | null>(null);

  const speedRef = useRef(speed);
  speedRef.current = speed;
  const menuOpenRef = useRef(menuOpen);
  menuOpenRef.current = menuOpen;
  const flashSeq = useRef(0);
  const flashTimer = useRef<number | null>(null);
  const idleTimer = useRef<number | null>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  /** The pointer is over the player, so its keys are the player's. */
  const hovered = useRef(false);

  const show = useCallback((next: Flash) => {
    setFlash(next);
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(null), 700);
  }, []);

  // ─── The bar's own visibility (full screen only) ───────────────────────────
  const wake = useCallback(() => {
    setVisible(true);
    if (idleTimer.current !== null) window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => {
      const el = videoRef.current;
      // Paused, or mid-menu, the bar is what you are looking at.
      if (!el || el.paused || menuOpenRef.current) return;
      setVisible(false);
    }, IDLE_MS);
  }, [videoRef]);

  useEffect(
    () => () => {
      if (idleTimer.current !== null) window.clearTimeout(idleTimer.current);
      if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    },
    []
  );

  // ─── Mirror the element ────────────────────────────────────────────────────
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;

    // A new element starts at full volume; the level is the viewer's, not the
    // file's, so it carries over - across a quality switch and across visits.
    const saved = loadVolume();
    el.volume = saved.volume;
    el.muted = saved.muted;

    const sync = () => {
      setPlaying(!el.paused && !el.ended);
      setTime(el.currentTime);
      setDuration(Number.isFinite(el.duration) ? el.duration : 0);
      setVolume(el.volume);
      setMuted(el.muted);
      setChapters(readChapters(el));
    };
    const onProgress = () => {
      const ranges = el.buffered;
      let end = 0;
      for (let i = 0; i < ranges.length; i++) {
        if (ranges.start(i) <= el.currentTime + 0.5) end = Math.max(end, ranges.end(i));
      }
      setBufferedEnd(end);
    };
    const onTime = () => {
      setTime(el.currentTime);
      onProgress();
    };
    const onPlayState = () => {
      setPlaying(!el.paused && !el.ended);
      wake();
    };
    const onVolume = () => {
      setVolume(el.volume);
      setMuted(el.muted);
      try {
        localStorage.setItem(VOLUME_KEY, JSON.stringify({ v: el.volume, m: el.muted }));
      } catch {
        /* nowhere to keep it; the level still holds for this visit */
      }
    };
    const onWaiting = () => setWaiting(true);
    const onMoving = () => setWaiting(false);
    // Chapter cues load a moment after the track itself appears.
    const onTracks = () => window.setTimeout(() => setChapters(readChapters(el)), 300);

    sync();
    onProgress();
    el.addEventListener('play', onPlayState);
    el.addEventListener('pause', onPlayState);
    el.addEventListener('ended', onPlayState);
    el.addEventListener('timeupdate', onTime);
    el.addEventListener('seeking', onTime);
    el.addEventListener('durationchange', sync);
    el.addEventListener('loadedmetadata', sync);
    el.addEventListener('progress', onProgress);
    el.addEventListener('volumechange', onVolume);
    el.addEventListener('waiting', onWaiting);
    el.addEventListener('playing', onMoving);
    el.addEventListener('canplay', onMoving);
    el.addEventListener('seeked', onMoving);
    el.textTracks?.addEventListener('addtrack', onTracks);
    return () => {
      el.removeEventListener('play', onPlayState);
      el.removeEventListener('pause', onPlayState);
      el.removeEventListener('ended', onPlayState);
      el.removeEventListener('timeupdate', onTime);
      el.removeEventListener('seeking', onTime);
      el.removeEventListener('durationchange', sync);
      el.removeEventListener('loadedmetadata', sync);
      el.removeEventListener('progress', onProgress);
      el.removeEventListener('volumechange', onVolume);
      el.removeEventListener('waiting', onWaiting);
      el.removeEventListener('playing', onMoving);
      el.removeEventListener('canplay', onMoving);
      el.removeEventListener('seeked', onMoving);
      el.textTracks?.removeEventListener('addtrack', onTracks);
    };
  }, [videoRef, sourceKey, wake]);

  useEffect(() => {
    setPipSupported(
      typeof document !== 'undefined' &&
        'pictureInPictureEnabled' in document &&
        document.pictureInPictureEnabled
    );
    const onChange = () => setFullscreen(document.fullscreenElement === wrapRef.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [wrapRef]);

  // ─── Actions ───────────────────────────────────────────────────────────────
  const togglePlay = useCallback(
    (announce = true) => {
      const el = videoRef.current;
      if (!el) return;
      if (el.paused || el.ended) void el.play().catch(() => {});
      else el.pause();
      if (announce) show({ kind: 'toggle', playing: el.paused, id: ++flashSeq.current });
      wake();
    },
    [videoRef, show, wake]
  );

  /** Seconds skipped by the run of presses in progress, so "+5" grows to "+15". */
  const seekRun = useRef({ side: 'right' as 'left' | 'right', total: 0, at: 0 });
  const seekBy = useCallback(
    (delta: number) => {
      const el = videoRef.current;
      if (!el) return;
      const end = Number.isFinite(el.duration) ? el.duration : el.currentTime + Math.abs(delta);
      const target = Math.min(Math.max(0, el.currentTime + delta), Math.max(0, end - 0.25));
      el.currentTime = target;
      setTime(target);
      const side = delta < 0 ? 'left' : 'right';
      const now = Date.now();
      const run = seekRun.current;
      const total =
        run.side === side && now - run.at < 900 ? run.total + Math.abs(delta) : Math.abs(delta);
      seekRun.current = { side, total, at: now };
      show({ kind: 'seek', side, seconds: total, id: ++flashSeq.current });
      wake();
    },
    [videoRef, show, wake]
  );

  const seekTo = useCallback(
    (target: number) => {
      const el = videoRef.current;
      if (!el || !Number.isFinite(el.duration)) return;
      el.currentTime = Math.min(Math.max(0, target), Math.max(0, el.duration - 0.25));
      setTime(el.currentTime);
      wake();
    },
    [videoRef, wake]
  );

  const changeVolume = useCallback(
    (next: number, announce = true) => {
      const el = videoRef.current;
      if (!el) return;
      const level = Math.round(Math.min(1, Math.max(0, next)) * 100) / 100;
      el.volume = level;
      // Turning it up is asking to hear it; turning it all the way down is mute.
      el.muted = level === 0;
      if (announce) show({ kind: 'volume', level, muted: level === 0, id: ++flashSeq.current });
      wake();
    },
    [videoRef, show, wake]
  );

  const toggleMute = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.muted || el.volume === 0) {
      el.muted = false;
      if (el.volume === 0) el.volume = 0.5;
    } else {
      el.muted = true;
    }
    show({ kind: 'volume', level: el.volume, muted: el.muted, id: ++flashSeq.current });
    wake();
  }, [videoRef, show, wake]);

  const toggleFullscreen = useCallback(() => {
    const box = wrapRef.current;
    const el = videoRef.current as
      (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (!box) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else if (box.requestFullscreen) {
      void box.requestFullscreen().catch(() => el?.webkitEnterFullscreen?.());
    } else {
      // iPhone: only the video element itself can go full screen, and it
      // brings the system's own controls with it.
      el?.webkitEnterFullscreen?.();
    }
    wake();
  }, [wrapRef, videoRef, wake]);

  const togglePip = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (document.pictureInPictureElement) void document.exitPictureInPicture();
    else void el.requestPictureInPicture?.().catch(() => {});
  }, [videoRef]);

  const stepSpeed = useCallback(
    (direction: 1 | -1) => {
      const current = speedRef.current;
      const at = SPEED_STEPS.findIndex((s) => Math.abs(s - current) < 0.01);
      const from = at >= 0 ? at : SPEED_STEPS.indexOf(1);
      const next = SPEED_STEPS[Math.min(SPEED_STEPS.length - 1, Math.max(0, from + direction))];
      if (next !== current) onSpeed(next);
      show({ kind: 'speed', rate: next, id: ++flashSeq.current });
      wake();
    },
    [onSpeed, show, wake]
  );

  // ─── Keyboard ──────────────────────────────────────────────────────────────
  // The keys belong to the player while it has your attention: the pointer is
  // over it, focus is inside it, or it is full screen. Never while typing -
  // a space in the chat box is a space.
  useEffect(() => {
    if (suspended) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const box = wrapRef.current;
      const el = videoRef.current;
      if (!box || !el) return;
      const focused = document.activeElement;
      if (isTyping(focused)) return;
      const mine =
        hovered.current ||
        document.fullscreenElement === box ||
        (focused !== null && box.contains(focused));
      if (!mine) return;
      // An open menu owns the arrows and Escape; a focused button owns Space
      // and Enter, which are how a keyboard presses it.
      if (menuOpenRef.current) return;
      const onControl = focused instanceof HTMLButtonElement && box.contains(focused);

      let handled = true;
      switch (e.key) {
        case ' ':
        case 'Spacebar':
          if (onControl) return;
          togglePlay();
          break;
        case 'k':
        case 'K':
          togglePlay();
          break;
        case 'ArrowLeft':
          seekBy(-SEEK_STEP);
          break;
        case 'ArrowRight':
          seekBy(SEEK_STEP);
          break;
        case 'j':
        case 'J':
          seekBy(-SEEK_STEP_LONG);
          break;
        case 'l':
        case 'L':
          seekBy(SEEK_STEP_LONG);
          break;
        case 'ArrowUp':
          changeVolume((el.muted ? 0 : el.volume) + VOLUME_STEP);
          break;
        case 'ArrowDown':
          changeVolume((el.muted ? 0 : el.volume) - VOLUME_STEP);
          break;
        case 'm':
        case 'M':
          toggleMute();
          break;
        case 'f':
        case 'F':
          toggleFullscreen();
          break;
        case 'c':
        case 'C':
          onToggleCaptions();
          break;
        case 'Home':
          seekTo(0);
          break;
        case 'End':
          seekTo(el.duration);
          break;
        case '>':
          stepSpeed(1);
          break;
        case '<':
          stepSpeed(-1);
          break;
        default:
          if (/^[0-9]$/.test(e.key) && Number.isFinite(el.duration)) {
            seekTo((Number(e.key) / 10) * el.duration);
          } else {
            handled = false;
          }
      }
      if (!handled) return;
      e.preventDefault();
      // The room has shortcuts of its own on some of these keys.
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [
    suspended,
    wrapRef,
    videoRef,
    togglePlay,
    seekBy,
    seekTo,
    changeVolume,
    toggleMute,
    toggleFullscreen,
    stepSpeed,
    onToggleCaptions,
  ]);

  // ─── The glass: taps and clicks on the picture itself ──────────────────────
  const lastTap = useRef<{ at: number; zone: 'left' | 'center' | 'right' } | null>(null);
  const singleTimer = useRef<number | null>(null);
  /** A press that began with the menu open only closes the menu. */
  const dismissing = useRef(false);

  const onGlassPointerDown = () => {
    dismissing.current = menuOpenRef.current;
  };

  const onGlassPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (dismissing.current) {
      dismissing.current = false;
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const zone = x < 0.35 ? 'left' : x > 0.65 ? 'right' : 'center';
    const now = Date.now();
    const previous = lastTap.current;
    const isDouble =
      previous !== null && now - previous.at < DOUBLE_TAP_MS && previous.zone === zone;
    lastTap.current = { at: now, zone };

    if (e.pointerType === 'mouse') {
      if (singleTimer.current !== null) window.clearTimeout(singleTimer.current);
      if (isDouble) {
        lastTap.current = null;
        toggleFullscreen();
        return;
      }
      // Held back a moment so the first click of a double-click does not
      // pause the film on its way to full screen.
      singleTimer.current = window.setTimeout(() => togglePlay(), 200);
      return;
    }

    // Touch.
    if (isDouble && zone !== 'center') {
      if (singleTimer.current !== null) window.clearTimeout(singleTimer.current);
      singleTimer.current = null;
      seekBy(zone === 'left' ? -SEEK_STEP : SEEK_STEP);
      // Keep the run alive: a third tap is another five seconds, not a new
      // gesture starting from scratch.
      lastTap.current = { at: now, zone };
      return;
    }
    if (singleTimer.current !== null) window.clearTimeout(singleTimer.current);
    singleTimer.current = window.setTimeout(() => {
      singleTimer.current = null;
      setVisible((shown) => {
        if (shown && !videoRef.current?.paused) return false;
        wake();
        return true;
      });
    }, DOUBLE_TAP_MS);
  };

  useEffect(
    () => () => {
      if (singleTimer.current !== null) window.clearTimeout(singleTimer.current);
    },
    []
  );

  // ─── Timeline ──────────────────────────────────────────────────────────────
  const timeAt = (clientX: number) => {
    const track = trackRef.current;
    if (!track || !duration) return null;
    const rect = track.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return { time: fraction * duration, x: fraction * rect.width };
  };

  const onTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const at = timeAt(e.clientX);
    if (!at) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setScrub(at.time);
    setHover(at);
    wake();
  };
  const onTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const at = timeAt(e.clientX);
    if (!at) return;
    setHover(at);
    if (scrub !== null) {
      setScrub(at.time);
      wake();
    }
  };
  const onTrackPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (scrub === null) return;
    const at = timeAt(e.clientX);
    setScrub(null);
    if (e.pointerType !== 'mouse') setHover(null);
    seekTo(at ? at.time : scrub);
  };
  const onTrackKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // The window-level handler already moves by SEEK_STEP for the arrows;
    // these are the slider's own extra keys.
    if (e.key === 'PageUp') seekBy(SEEK_STEP_LONG * 3);
    else if (e.key === 'PageDown') seekBy(-SEEK_STEP_LONG * 3);
    else return;
    e.preventDefault();
  };

  // Chapters as segments of the rail. A file without any is one segment - the
  // gaps only ever mean something real.
  const segments = useMemo<Chapter[]>(() => {
    if (duration <= 0) return [{ start: 0, end: 1, title: '' }];
    const usable = chapters.filter((c) => c.end > c.start && c.start < duration);
    if (usable.length < 2) return [{ start: 0, end: duration, title: usable[0]?.title ?? '' }];
    return usable.map((c, i) => ({
      start: i === 0 ? 0 : c.start,
      end: i === usable.length - 1 ? duration : Math.min(c.end, usable[i + 1].start),
      title: c.title,
    }));
  }, [chapters, duration]);

  const shownTime = scrub ?? time;
  const chapterIndex = segments.findIndex((s) => shownTime >= s.start && shownTime < s.end);
  const currentChapter = segments.length > 1 && chapterIndex >= 0 ? segments[chapterIndex] : null;
  const hoverChapter =
    hover && segments.length > 1
      ? segments.find((s) => hover.time >= s.start && hover.time < s.end)
      : null;

  const inFullscreen = fullscreen;
  const barUp = !inFullscreen || visible || !playing || menuOpen || scrub !== null;
  const level = muted ? 0 : volume;
  const VolumeIcon = level === 0 ? VolumeX : level < 0.5 ? Volume1 : Volume2;
  const spinning = (waiting || starved) && playing && !suspended;
  const total = duration > 0 ? duration : 1;

  /** One chapter's slice of the rail: what is buffered (or arrived), and what is played. */
  const renderSegment = (segment: Chapter, index: number) => {
    const length = Math.max(0.0001, segment.end - segment.start);
    const playedPart = Math.min(1, Math.max(0, (shownTime - segment.start) / length));
    const bufferedPart = Math.min(1, Math.max(0, (bufferedEnd - segment.start) / length));
    let arrived: React.ReactNode = null;
    if (arrivalMap && duration > 0) {
      // The slice of the arrival map that falls inside this chapter.
      const from = Math.floor((segment.start / duration) * arrivalMap.length);
      const to = Math.max(from + 1, Math.ceil((segment.end / duration) * arrivalMap.length));
      arrived = (
        <div className="absolute inset-0 flex">
          {arrivalMap
            .slice(from, to)
            .split('')
            .map((digit, i) => (
              <span
                key={i}
                className="h-full flex-1 bg-white"
                style={{ opacity: (Number(digit) / 9) * 0.38 }}
              />
            ))}
        </div>
      );
    }
    return (
      <div
        key={index}
        className="player-segment relative h-full overflow-hidden"
        style={{ flexGrow: length / total, flexBasis: 0 }}
      >
        {arrived ?? (
          <div
            className="absolute inset-y-0 left-0 bg-white/30"
            style={{ width: `${bufferedPart * 100}%` }}
          />
        )}
        <div
          className="absolute inset-y-0 left-0 bg-primary"
          style={{ width: `${playedPart * 100}%` }}
        />
      </div>
    );
  };

  const played = duration > 0 ? Math.min(1, shownTime / duration) : 0;

  return (
    <>
      {/* ── The picture ── */}
      <div
        data-fs={inFullscreen ? '' : undefined}
        className={`group/stage relative bg-black select-none ${
          inFullscreen
            ? 'flex-1 min-h-0'
            : 'aspect-video md:max-h-[calc(100dvh-19rem)] md:min-h-[12rem]'
        } ${inFullscreen && !barUp ? 'cursor-none' : ''}`}
        onPointerMove={(e) => {
          if (e.pointerType === 'mouse') wake();
        }}
        onPointerEnter={() => {
          hovered.current = true;
        }}
        onPointerLeave={() => {
          hovered.current = false;
        }}
      >
        {children}

        {!suspended && (
          <>
            {/* The glass. Everything on the picture that is not a control. */}
            <div
              className="absolute inset-0 z-10"
              style={{ touchAction: 'manipulation' }}
              onPointerDown={onGlassPointerDown}
              onPointerUp={onGlassPointerUp}
            />

            {/* What you just did, said once and taken away. */}
            {flash?.kind === 'seek' && (
              <div
                key={flash.id}
                aria-hidden
                className={`player-flash pointer-events-none absolute inset-y-0 z-10 flex w-[35%] items-center justify-center ${
                  flash.side === 'left' ? 'left-0' : 'right-0'
                }`}
              >
                <span className="flex flex-col items-center gap-1 rounded-full bg-black/55 px-5 py-4 text-white">
                  {flash.side === 'left' ? <RotateCcw size={22} /> : <RotateCw size={22} />}
                  <span className="font-mono text-xs font-semibold tabular-nums">
                    {flash.side === 'left' ? '−' : '+'}
                    {flash.seconds}s
                  </span>
                </span>
              </div>
            )}
            {flash && flash.kind !== 'seek' && (
              <div
                key={flash.id}
                aria-hidden
                className="player-flash pointer-events-none absolute inset-0 z-10 flex items-center justify-center"
              >
                <span className="flex min-w-[4.5rem] flex-col items-center gap-1.5 rounded-2xl bg-black/60 px-5 py-4 text-white">
                  {flash.kind === 'toggle' &&
                    (flash.playing ? (
                      <Pause size={26} fill="currentColor" />
                    ) : (
                      <Play size={26} fill="currentColor" />
                    ))}
                  {flash.kind === 'volume' && (
                    <>
                      {flash.muted ? (
                        <VolumeX size={24} />
                      ) : flash.level < 0.5 ? (
                        <Volume1 size={24} />
                      ) : (
                        <Volume2 size={24} />
                      )}
                      <span className="font-mono text-xs font-semibold tabular-nums">
                        {flash.muted ? 'Muted' : `${Math.round(flash.level * 100)}%`}
                      </span>
                    </>
                  )}
                  {flash.kind === 'speed' && (
                    <span className="font-mono text-sm font-semibold tabular-nums">
                      {flash.rate === 1 ? 'Normal' : `${flash.rate}×`}
                    </span>
                  )}
                </span>
              </div>
            )}

            {spinning && !flash && (
              <div
                aria-hidden
                className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center"
              >
                <Loader2 size={36} className="animate-spin text-white/85" />
              </div>
            )}

            {/* On a phone the centre of the picture is where a thumb goes to
                pause; on a desktop it is only the invitation to press play. */}
            {barUp && !spinning && !flash && (
              <button
                type="button"
                onClick={() => togglePlay(false)}
                aria-label={playing ? 'Pause' : 'Play'}
                data-paused={playing ? undefined : ''}
                className="player-center absolute left-1/2 top-1/2 z-10 flex h-14 w-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white"
              >
                {playing ? (
                  <Pause size={24} fill="currentColor" />
                ) : (
                  <Play size={24} fill="currentColor" className="ml-0.5" />
                )}
              </button>
            )}

            {menu}
          </>
        )}
      </div>

      {/* ── The bar ── */}
      <div
        ref={controlsRef}
        className={`player-bar z-20 select-none ${
          inFullscreen
            ? `absolute inset-x-0 bottom-0 transition-opacity duration-200 ${
                barUp ? 'opacity-100' : 'pointer-events-none opacity-0'
              }`
            : 'relative'
        } ${suspended ? 'opacity-60' : ''}`}
        // inert while hidden or while an overlay has the picture: an invisible
        // or meaningless control must not take a tap, or a Tab.
        inert={!barUp || suspended}
        onPointerEnter={() => {
          hovered.current = true;
          wake();
        }}
        onPointerMove={(e) => {
          if (e.pointerType === 'mouse') wake();
        }}
        onPointerLeave={() => {
          hovered.current = false;
        }}
      >
        {/* Timeline */}
        <div className="px-3 sm:px-4 pt-2">
          <div
            ref={trackRef}
            role="slider"
            tabIndex={0}
            aria-label="Seek"
            aria-valuemin={0}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(shownTime)}
            aria-valuetext={`${clock(shownTime)} of ${clock(duration)}${
              currentChapter?.title ? `, ${currentChapter.title}` : ''
            }`}
            className="player-track relative flex h-4 cursor-pointer items-center outline-none"
            style={{ touchAction: 'none' }}
            onPointerDown={onTrackPointerDown}
            onPointerMove={onTrackPointerMove}
            onPointerUp={onTrackPointerUp}
            onKeyDown={onTrackKeyDown}
            onPointerCancel={() => {
              setScrub(null);
              setHover(null);
            }}
            onPointerLeave={() => {
              if (scrub === null) setHover(null);
            }}
          >
            <div className="player-rail flex w-full" style={{ gap: SEGMENT_GAP }}>
              {segments.map(renderSegment)}
            </div>
            <span
              aria-hidden
              className={`player-thumb absolute top-1/2 h-3 w-3 rounded-full bg-white shadow-[0_0_0_3px_var(--primary)] ${
                scrub !== null ? 'player-thumb-on' : ''
              }`}
              style={{ left: `${played * 100}%` }}
            />
            {hover && duration > 0 && (
              <span
                aria-hidden
                className="pointer-events-none absolute bottom-full mb-2 flex max-w-[14rem] -translate-x-1/2 flex-col items-center rounded-md bg-black/90 px-2 py-1 text-center text-white shadow-lg"
                style={{ left: `clamp(2rem, ${hover.x}px, calc(100% - 2rem))` }}
              >
                {hoverChapter?.title && (
                  <span className="max-w-full truncate text-[11px] font-semibold">
                    {hoverChapter.title}
                  </span>
                )}
                <span className="font-mono text-[10px] font-semibold tabular-nums text-white/85">
                  {clock(hover.time)}
                </span>
              </span>
            )}
          </div>
        </div>

        {/* Buttons */}
        <div className="flex items-center gap-0.5 sm:gap-1 px-1.5 sm:px-2.5 pb-1.5 pt-0.5 text-white">
          <IconButton label={playing ? 'Pause (k)' : 'Play (k)'} onClick={() => togglePlay(false)}>
            {playing ? (
              <Pause size={18} fill="currentColor" />
            ) : (
              <Play size={18} fill="currentColor" />
            )}
          </IconButton>

          <div className="player-volume flex items-center">
            <IconButton label={level === 0 ? 'Unmute (m)' : 'Mute (m)'} onClick={toggleMute}>
              <VolumeIcon size={18} />
            </IconButton>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={Math.round(level * 100)}
              onChange={(e) => changeVolume(Number(e.target.value) / 100, false)}
              aria-label="Volume"
              aria-valuetext={`${Math.round(level * 100)}%`}
              className="volume-range player-volume-range"
              style={{ ['--fill' as string]: `${Math.round(level * 100)}%` }}
            />
          </div>

          <span className="ml-1.5 whitespace-nowrap text-[13px] font-semibold tabular-nums text-white">
            {clock(shownTime)}
            <span className="font-medium text-white/50"> / {clock(duration)}</span>
          </span>

          <span className="flex-1 min-w-2" />

          {/* What is happening, or which chapter this is. Status wins: it is
              the thing worth knowing right now. */}
          {(status || currentChapter?.title) && (
            <span className="hidden sm:block min-w-0 max-w-[16rem] truncate px-1.5 text-[13px] font-medium text-white/90">
              {status ?? `${chapterIndex + 1}. ${currentChapter?.title ?? ''}`}
            </span>
          )}

          {qualityText && (
            <button
              type="button"
              onClick={() => onOpenMenu('quality')}
              title="Quality"
              aria-label={`Quality: ${qualityText}`}
              className="player-chip"
            >
              {qualityText}
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpenMenu('speed')}
            title="Playback speed"
            aria-label={`Playback speed: ${speed}×`}
            className="player-chip"
          >
            {speed}×
          </button>

          <IconButton
            label={
              hasCaptions
                ? captionsOn
                  ? 'Subtitles off (c)'
                  : 'Subtitles on (c)'
                : 'Add subtitles (c)'
            }
            onClick={onToggleCaptions}
            active={captionsOn}
            className="hidden sm:inline-flex"
          >
            {captionsOn || !hasCaptions ? <Captions size={18} /> : <CaptionsOff size={18} />}
          </IconButton>
          <IconButton
            label="Settings"
            onClick={() => onOpenMenu()}
            buttonRef={gearRef}
            expanded={menuOpen}
            active={menuOpen}
          >
            <Settings
              size={17}
              className={`transition-transform duration-200 ${menuOpen ? 'rotate-45' : ''}`}
            />
          </IconButton>
          {pipSupported && (
            <IconButton
              label="Picture-in-picture"
              onClick={togglePip}
              className="hidden sm:inline-flex"
            >
              <PictureInPicture2 size={17} />
            </IconButton>
          )}
          <IconButton
            label={fullscreen ? 'Exit full screen (f)' : 'Full screen (f)'}
            onClick={toggleFullscreen}
          >
            {fullscreen ? <Minimize size={17} /> : <Maximize size={17} />}
          </IconButton>
        </div>
      </div>
    </>
  );
}
