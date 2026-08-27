'use client';

import * as React from 'react';

export type ScrubAxis = 'horizontal' | 'vertical';
export type ScrubTrackingArea = 'component' | 'window';
export type ScrubObjectFit = 'cover' | 'contain' | 'fill';
export type ScrubMode = 'auto' | 'prerender' | 'seek';
export type ScrubPhase = 'idle' | 'loading' | 'prerendering' | 'ready';

export interface FilmstripFrame {
  time: number;
  src: string;
}

export interface CursorScrubVideoProps {
  /** Video URL, or a File/Blob. Object URLs are created and revoked for you. */
  video: string | File | Blob | null | undefined;
  /**
   * How the playhead is driven.
   *
   * `prerender` plays the clip through once, caches every decoded frame as a
   * bitmap, then draws from that cache. Scrubbing becomes a canvas blit, so it is
   * instant and exact no matter how the file is encoded.
   *
   * `seek` assigns `video.currentTime` directly. Only smooth if the file was
   * encoded with every frame as a keyframe, because browsers can only land on
   * keyframes and each seek costs a decode.
   *
   * `auto` prerenders where the browser supports it, and falls back to seeking.
   */
  mode?: ScrubMode;
  /** Which cursor axis drives playback position. */
  axis?: ScrubAxis;
  /**
   * Flip the mapping. Off: start of the axis shows the first frame. On: start of
   * the axis shows the last frame. Which one is correct depends on which way the
   * subject turns through the clip.
   */
  reverse?: boolean;
  /** Measure the cursor against the component box, or against the whole viewport. */
  trackingArea?: ScrubTrackingArea;
  /**
   * Fraction of the clip the cursor sweeps, 0..1. Trims dead frames off either
   * end so the extremes of the axis line up with the extremes of the turn.
   */
  rangeStart?: number;
  rangeEnd?: number;
  /** 0.02 (heavy lag) to 1 (locked to the cursor). Frame-rate independent. */
  smoothing?: number;
  /** Cap on cached frames. Memory scales with this times captureWidth. */
  maxFrames?: number;
  /** Cached frames are downscaled to this width. */
  captureWidth?: number;
  /** Playback rate used during the capture pass. Higher loads faster. */
  captureRate?: number;
  objectFit?: ScrubObjectFit;
  /** Cover the video with a solid colour until the first frame is ready. */
  showPoster?: boolean;
  posterColor?: string;
  borderRadius?: number;
  /** Overlay a live readout of cursor position, mapped frame, and time. */
  debug?: boolean;
  /** Evenly spaced thumbnails from the capture pass, for direction calibration. */
  onFilmstrip?: (frames: FilmstripFrame[]) => void;
  /** Shown when no video source is set. */
  placeholder?: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}

/** Below this delta a seek is not worth issuing. */
const SEEK_EPSILON = 1 / 240;
/** A seek that never reports back is assumed lost after this long. */
const SEEK_TIMEOUT_MS = 500;
/** Seeking to the exact duration is unreliable, so stop just short of it. */
const END_MARGIN = 0.04;
/** Where the playhead sits before the cursor has ever moved. */
const REST_POSITION = 0.5;
/** How many thumbnails the filmstrip callback receives. */
const FILMSTRIP_COUNT = 10;
const FILMSTRIP_WIDTH = 160;
/** Give up on a capture pass that stalls this far past the clip length. */
const CAPTURE_GRACE_MS = 8000;

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

type ResolvedSource = { src: string; revoke: boolean };

function resolveSource(value: CursorScrubVideoProps['video']): ResolvedSource | null {
  if (!value) return null;
  if (typeof value === 'string') {
    return value.trim() ? { src: value, revoke: false } : null;
  }
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return null;
  }
  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    return { src: URL.createObjectURL(value), revoke: true };
  }
  return null;
}

type CachedFrame = { bitmap: ImageBitmap; time: number };

function supportsPrerender(el: HTMLVideoElement): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.OffscreenCanvas === 'function' &&
    typeof createImageBitmap === 'function' &&
    typeof el.requestVideoFrameCallback === 'function'
  );
}

function drawFitted(
  ctx: CanvasRenderingContext2D,
  bitmap: ImageBitmap,
  width: number,
  height: number,
  fit: ScrubObjectFit
): void {
  ctx.clearRect(0, 0, width, height);
  if (fit === 'fill') {
    ctx.drawImage(bitmap, 0, 0, width, height);
    return;
  }
  const ratioX = width / bitmap.width;
  const ratioY = height / bitmap.height;
  const scale = fit === 'cover' ? Math.max(ratioX, ratioY) : Math.min(ratioX, ratioY);
  const drawWidth = bitmap.width * scale;
  const drawHeight = bitmap.height * scale;
  ctx.drawImage(bitmap, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
}

export default function CursorScrubVideo({
  video,
  mode = 'auto',
  axis = 'horizontal',
  reverse = false,
  trackingArea = 'window',
  rangeStart = 0,
  rangeEnd = 1,
  smoothing = 0.3,
  maxFrames = 120,
  captureWidth = 960,
  captureRate = 2,
  objectFit = 'cover',
  showPoster = true,
  posterColor = '#f5f5f5',
  borderRadius = 0,
  debug = false,
  onFilmstrip,
  placeholder = 'Add a video file',
  className,
  style,
}: CursorScrubVideoProps) {
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const debugRef = React.useRef<HTMLDivElement | null>(null);

  const rafRef = React.useRef(0);
  const lastFrameRef = React.useRef(0);
  /** Raw cursor position in client coordinates, or null before the first move. */
  const pointerRef = React.useRef<{ x: number; y: number } | null>(null);
  /** Smoothed playback position in seconds. */
  const currentTimeRef = React.useRef(0);
  const durationRef = React.useRef(0);
  const seekPendingRef = React.useRef(false);
  const seekIssuedAtRef = React.useRef(0);
  const snapNextFrameRef = React.useRef(true);

  const framesRef = React.useRef<CachedFrame[]>([]);
  const drawnIndexRef = React.useRef(-1);

  const [videoSrc, setVideoSrc] = React.useState('');
  const [phase, setPhase] = React.useState<ScrubPhase>('idle');
  const [progress, setProgress] = React.useState(0);
  const [usingFrames, setUsingFrames] = React.useState(false);

  const phaseRef = React.useRef(phase);
  phaseRef.current = phase;
  const usingFramesRef = React.useRef(usingFrames);
  usingFramesRef.current = usingFrames;

  // Read inside the rAF loop, so changing a prop never restarts it.
  const optionsRef = React.useRef({
    axis,
    reverse,
    trackingArea,
    rangeStart,
    rangeEnd,
    smoothing,
    objectFit,
  });
  optionsRef.current = {
    axis,
    reverse,
    trackingArea,
    rangeStart,
    rangeEnd,
    smoothing,
    objectFit,
  };

  const filmstripRef = React.useRef(onFilmstrip);
  filmstripRef.current = onFilmstrip;

  const releaseFrames = React.useCallback(() => {
    for (const frame of framesRef.current) frame.bitmap.close();
    framesRef.current = [];
    drawnIndexRef.current = -1;
  }, []);

  // Resolve the source and own the object URL lifetime.
  React.useEffect(() => {
    const resolved = resolveSource(video);
    setVideoSrc(resolved?.src ?? '');
    setPhase(resolved ? 'loading' : 'idle');
    setProgress(0);
    setUsingFrames(false);

    durationRef.current = 0;
    currentTimeRef.current = 0;
    seekPendingRef.current = false;
    snapNextFrameRef.current = true;
    releaseFrames();

    return () => {
      if (resolved?.revoke) URL.revokeObjectURL(resolved.src);
    };
  }, [video, releaseFrames]);

  // Load the source, then either cache every frame or fall back to seeking.
  React.useEffect(() => {
    const el = videoRef.current;
    if (!el || !videoSrc) return;

    let disposed = false;

    const waitForMetadata = () =>
      new Promise<void>((resolve, reject) => {
        if (el.readyState >= 1) {
          resolve();
          return;
        }
        const onLoaded = () => {
          cleanup();
          resolve();
        };
        const onError = () => {
          cleanup();
          reject(new Error('video failed to load'));
        };
        const cleanup = () => {
          el.removeEventListener('loadedmetadata', onLoaded);
          el.removeEventListener('error', onError);
        };
        el.addEventListener('loadedmetadata', onLoaded);
        el.addEventListener('error', onError);
      });

    /**
     * Play the clip through once and keep every frame the compositor presents.
     * Playback decodes sequentially, so this reaches frames that seeking cannot
     * land on when the file has sparse keyframes.
     */
    const capture = (duration: number) =>
      new Promise<CachedFrame[]>((resolve) => {
        const frames: CachedFrame[] = [];
        const strip: FilmstripFrame[] = [];

        const scale = Math.min(1, captureWidth / (el.videoWidth || captureWidth));
        const width = Math.max(2, Math.round((el.videoWidth || captureWidth) * scale));
        const height = Math.max(2, Math.round((el.videoHeight || width) * scale));

        const off = new OffscreenCanvas(width, height);
        const offCtx = off.getContext('2d');

        const thumb = document.createElement('canvas');
        thumb.width = FILMSTRIP_WIDTH;
        thumb.height = Math.max(1, Math.round((height / width) * FILMSTRIP_WIDTH));
        const thumbCtx = thumb.getContext('2d');

        if (!offCtx) {
          resolve(frames);
          return;
        }

        const minGap = duration / Math.max(1, maxFrames);
        const stripGap = duration / (FILMSTRIP_COUNT - 1);
        let lastCaptured = -Infinity;
        let nextStripAt = 0;
        let settled = false;

        const finish = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          el.removeEventListener('ended', finish);
          el.pause();
          el.playbackRate = 1;
          if (strip.length) filmstripRef.current?.(strip);
          resolve(frames);
        };

        const onFrame = (_now: number, metadata: VideoFrameCallbackMetadata) => {
          if (disposed || settled) return;
          const time = metadata.mediaTime;

          if (time - lastCaptured >= minGap || frames.length === 0) {
            lastCaptured = time;
            offCtx.drawImage(el, 0, 0, width, height);
            // Synchronous, so the canvas cannot be overwritten mid-transfer.
            frames.push({ bitmap: off.transferToImageBitmap(), time });
            setProgress(clamp01(time / duration));

            if (thumbCtx && time >= nextStripAt && strip.length < FILMSTRIP_COUNT) {
              nextStripAt += stripGap;
              thumbCtx.drawImage(el, 0, 0, thumb.width, thumb.height);
              strip.push({ time, src: thumb.toDataURL('image/jpeg', 0.6) });
            }
          }

          if (frames.length >= maxFrames) {
            finish();
            return;
          }
          el.requestVideoFrameCallback(onFrame);
        };

        const timer = window.setTimeout(
          finish,
          (duration * 1000) / Math.max(0.1, captureRate) + CAPTURE_GRACE_MS
        );

        el.addEventListener('ended', finish);
        el.requestVideoFrameCallback(onFrame);
        el.playbackRate = Math.max(0.1, captureRate);
        el.currentTime = 0;
        const played = el.play();
        if (played && typeof played.catch === 'function') {
          // Autoplay is permitted because the element is muted, but if the
          // browser refuses there is nothing to capture.
          played.catch(finish);
        }
      });

    const run = async () => {
      try {
        await waitForMetadata();
      } catch {
        if (!disposed) setPhase('idle');
        return;
      }
      if (disposed) return;

      const duration = Number.isFinite(el.duration) ? el.duration : 0;
      durationRef.current = duration;
      if (duration <= 0) {
        setPhase('ready');
        return;
      }

      const wantsPrerender = mode === 'prerender' || (mode === 'auto' && supportsPrerender(el));

      if (wantsPrerender && supportsPrerender(el)) {
        setPhase('prerendering');
        const frames = await capture(duration);
        if (disposed) {
          for (const frame of frames) frame.bitmap.close();
          return;
        }
        if (frames.length >= 2) {
          framesRef.current = frames;
          setUsingFrames(true);
          setPhase('ready');
          return;
        }
        for (const frame of frames) frame.bitmap.close();
      }

      // Seek fallback. Safari will not paint until the element has played once.
      el.pause();
      el.playbackRate = 1;
      try {
        el.currentTime = 0;
      } catch {
        // Seeking can throw while the element is tearing down.
      }
      if (!disposed) {
        setUsingFrames(false);
        setPhase('ready');
      }
    };

    const onSeeking = () => {
      seekPendingRef.current = true;
    };
    const onSeeked = () => {
      seekPendingRef.current = false;
    };
    el.addEventListener('seeking', onSeeking);
    el.addEventListener('seeked', onSeeked);

    el.disableRemotePlayback = true;
    el.load();
    void run();

    return () => {
      disposed = true;
      el.removeEventListener('seeking', onSeeking);
      el.removeEventListener('seeked', onSeeked);
      el.pause();
    };
  }, [videoSrc, mode, maxFrames, captureWidth, captureRate]);

  React.useEffect(() => releaseFrames, [releaseFrames]);

  // Keep the canvas backing store matched to the box and the device pixel ratio.
  React.useEffect(() => {
    if (!usingFrames || typeof window === 'undefined') return;
    const root = rootRef.current;
    const canvas = canvasRef.current;
    if (!root || !canvas) return;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.round(root.clientWidth * dpr));
      const height = Math.max(1, Math.round(root.clientHeight * dpr));
      if (canvas.width === width && canvas.height === height) return;
      canvas.width = width;
      canvas.height = height;
      // Force the next tick to repaint at the new size.
      drawnIndexRef.current = -1;
    };

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(root);
    return () => observer.disconnect();
  }, [usingFrames]);

  // Cursor tracking. Always listens on the window, so the playhead keeps tracking
  // when the cursor is outside the component instead of freezing on a stale value.
  // The handler only records raw coordinates; the rAF loop maps them, which keeps
  // the layout read out of the event and picks up scroll and resize for free.
  React.useEffect(() => {
    if (typeof window === 'undefined') return;

    const onPointerMove = (event: PointerEvent) => {
      pointerRef.current = { x: event.clientX, y: event.clientY };
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => window.removeEventListener('pointermove', onPointerMove);
  }, []);

  // The scrub loop.
  React.useEffect(() => {
    if (!videoSrc || typeof window === 'undefined') return;

    lastFrameRef.current = 0;

    const tick = (now: number) => {
      rafRef.current = requestAnimationFrame(tick);

      const duration = durationRef.current;
      const last = lastFrameRef.current;
      lastFrameRef.current = now;
      if (phaseRef.current !== 'ready' || duration <= 0) return;

      const opts = optionsRef.current;
      const horizontal = opts.axis === 'horizontal';
      const pointer = pointerRef.current;

      // Cursor position along the tracked axis, 0..1.
      let cursor = REST_POSITION;
      if (pointer) {
        if (opts.trackingArea === 'window') {
          const size = horizontal ? window.innerWidth : window.innerHeight;
          cursor = clamp01((horizontal ? pointer.x : pointer.y) / (size || 1));
        } else {
          const rect = rootRef.current?.getBoundingClientRect();
          if (rect) {
            const size = horizontal ? rect.width : rect.height;
            const offset = horizontal ? pointer.x - rect.left : pointer.y - rect.top;
            cursor = clamp01(offset / (size || 1));
          }
        }
      }

      // Map onto the usable slice of the clip. Swapping the bounds is a second
      // way to reverse, so normalise them rather than trusting the order.
      const frame = opts.reverse ? 1 - cursor : cursor;
      const lo = clamp01(Math.min(opts.rangeStart, opts.rangeEnd));
      const hi = clamp01(Math.max(opts.rangeStart, opts.rangeEnd));
      const target = clamp(
        (lo + frame * (hi - lo)) * duration,
        0,
        Math.max(0, duration - END_MARGIN)
      );

      if (snapNextFrameRef.current) {
        snapNextFrameRef.current = false;
        currentTimeRef.current = target;
      } else {
        // Frame-rate independent exponential easing, normalised to 60fps.
        const dt = last ? Math.min((now - last) / 1000, 0.1) : 1 / 60;
        const factor = clamp01(opts.smoothing);
        const alpha = factor >= 1 ? 1 : 1 - Math.pow(1 - factor, dt * 60);
        currentTimeRef.current += (target - currentTimeRef.current) * alpha;
      }

      const next = currentTimeRef.current;

      if (debugRef.current) {
        const frames = framesRef.current;
        const source = usingFramesRef.current ? `${frames.length} cached frames` : 'seeking';
        debugRef.current.textContent =
          `${opts.axis}${opts.reverse ? ' reversed' : ''} / ${opts.trackingArea} / ${source} - ` +
          `cursor ${Math.round(cursor * 100)}% - frame ${Math.round(frame * 100)}% - ` +
          `${next.toFixed(2)}s of ${duration.toFixed(2)}s`;
      }

      if (usingFramesRef.current) {
        const frames = framesRef.current;
        const canvas = canvasRef.current;
        if (!frames.length || !canvas) return;

        // Frames are near-evenly spaced, so index by ratio then nudge to the
        // true nearest neighbour to absorb any jitter in capture timing.
        let index = clamp(
          Math.round((next / duration) * (frames.length - 1)),
          0,
          frames.length - 1
        );
        while (
          index > 0 &&
          Math.abs(frames[index - 1].time - next) < Math.abs(frames[index].time - next)
        ) {
          index -= 1;
        }
        while (
          index < frames.length - 1 &&
          Math.abs(frames[index + 1].time - next) < Math.abs(frames[index].time - next)
        ) {
          index += 1;
        }

        if (index === drawnIndexRef.current) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        drawFitted(ctx, frames[index].bitmap, canvas.width, canvas.height, opts.objectFit);
        drawnIndexRef.current = index;
        return;
      }

      const el = videoRef.current;
      if (!el) return;

      // Stacking seeks makes the browser drop them, so wait for the last one to
      // land. The timeout covers seeks that never report back.
      if (seekPendingRef.current) {
        if (now - seekIssuedAtRef.current < SEEK_TIMEOUT_MS) return;
        seekPendingRef.current = false;
      }

      if (Math.abs(el.currentTime - next) <= SEEK_EPSILON) return;

      seekPendingRef.current = true;
      seekIssuedAtRef.current = now;
      try {
        el.currentTime = next;
      } catch {
        seekPendingRef.current = false;
      }
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    };
  }, [videoSrc]);

  const covered = phase !== 'ready';

  return (
    <div
      ref={rootRef}
      className={className}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        borderRadius,
        background: posterColor,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        ...style,
      }}
    >
      {videoSrc ? (
        <>
          <video
            ref={videoRef}
            src={videoSrc}
            muted
            playsInline
            preload="auto"
            style={{
              width: '100%',
              height: '100%',
              objectFit,
              display: 'block',
              // Kept mounted as the decode source, but the canvas is what shows.
              opacity: usingFrames ? 0 : 1,
              pointerEvents: 'none',
            }}
          />
          {usingFrames ? (
            <canvas
              ref={canvasRef}
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                display: 'block',
              }}
            />
          ) : null}
          {showPoster ? (
            <div
              aria-hidden
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: posterColor,
                color: 'rgba(128, 128, 128, 0.9)',
                font: '12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace',
                opacity: covered ? 1 : 0,
                transition: 'opacity 220ms ease',
                pointerEvents: 'none',
              }}
            >
              {phase === 'prerendering' ? `Caching frames ${Math.round(progress * 100)}%` : null}
            </div>
          ) : null}
          {debug ? (
            <div
              ref={debugRef}
              style={{
                position: 'absolute',
                left: 8,
                bottom: 8,
                padding: '4px 8px',
                borderRadius: 4,
                background: 'rgba(0, 0, 0, 0.7)',
                color: '#fff',
                font: '11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace',
                whiteSpace: 'nowrap',
                pointerEvents: 'none',
              }}
            />
          ) : null}
        </>
      ) : (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: '100%',
            height: '100%',
            padding: 12,
            color: '#000',
            fontSize: 14,
            lineHeight: 1.2,
            letterSpacing: '-0.01em',
            textAlign: 'center',
          }}
        >
          {placeholder}
        </div>
      )}
    </div>
  );
}
