'use client';

import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { mayContainEmoji } from './emojiQuick';

/**
 * A text <input> whose emoji show as Apple art while you type.
 *
 * An <input> can only draw text in fonts, so anything typed or picked into one
 * came out in the platform's emoji font - Segoe on Windows, Noto on Android -
 * right beside messages drawn in Apple's set. This keeps the real input (caret,
 * selection, IME, autofill, paste and the keyboard all stay native) and paints
 * its text through a mirror layered exactly underneath:
 *
 * - The input's own glyphs are made invisible with -webkit-text-fill-color,
 *   which, unlike `color`, leaves the caret drawn in the text colour.
 * - The mirror draws the same text in the same font. Each emoji becomes a box
 *   exactly as wide as the native glyph it replaces (measured with a canvas in
 *   the input's font), so every character after it - and the caret - lines up.
 * - The mirror follows the input's horizontal scroll once the text overflows.
 *
 * Only switched on while the value actually holds an emoji, so plain typing
 * renders exactly as a normal input. On Apple devices the system font already
 * is Apple's set, so it never switches on there.
 */

// The segmenter and the emoji index are loaded the first time a field actually
// holds an emoji, so a page with a plain name field (start, join) doesn't ship
// them up front. In the room they are already loaded and this resolves at once.
type Segment = { text: string } | { file: string; char: string };
let lib: { segment: (t: string) => Segment[]; url: (file: string) => string } | null = null;
let libPromise: Promise<void> | null = null;
function loadLib(): Promise<void> {
  libPromise ??= Promise.all([import('./AppleEmoji'), import('@/services/emojiAssets')]).then(
    ([a, b]) => {
      lib = { segment: a.segmentEmojiText, url: b.appleEmojiUrlFromFile };
    }
  );
  return libPromise;
}

type Metrics = {
  font: string;
  fontSize: number;
  color: string;
  letterSpacing: string;
  lineHeight: string;
  paddingLeft: number;
  paddingRight: number;
  textAlign: string;
};

let measureCtx: CanvasRenderingContext2D | null = null;
const widthCache = new Map<string, number>();
function nativeWidth(font: string, text: string): number {
  const key = `${font}|${text}`;
  const cached = widthCache.get(key);
  if (cached !== undefined) return cached;
  measureCtx ??= document.createElement('canvas').getContext('2d');
  let w = 0;
  if (measureCtx) {
    measureCtx.font = font;
    w = measureCtx.measureText(text).width;
  }
  widthCache.set(key, w);
  return w;
}

function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform || '') || /iPhone|iPad|iPod/.test(ua);
}

type Props = React.InputHTMLAttributes<HTMLInputElement> & {
  /** Layout classes for the box the input sits in (flex-1, min-w-0, ...). */
  wrapperClassName?: string;
};

export const AppleEmojiInput = forwardRef<HTMLInputElement, Props>(function AppleEmojiInput(
  { wrapperClassName, className, value, style, ...rest },
  ref
) {
  const inputRef = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => inputRef.current as HTMLInputElement);
  const contentRef = useRef<HTMLSpanElement>(null);

  const [nativeIsApple, setNativeIsApple] = useState(true);
  useEffect(() => setNativeIsApple(isApplePlatform()), []);

  const text = typeof value === 'string' ? value : String(value ?? '');
  const maybe = mayContainEmoji(text);
  const [libReady, setLibReady] = useState(lib !== null);
  useEffect(() => {
    if (maybe && !libReady) void loadLib().then(() => setLibReady(true));
  }, [maybe, libReady]);
  const segments = useMemo(
    () => (maybe && libReady && lib ? lib.segment(text) : null),
    [text, maybe, libReady]
  );
  const active = !nativeIsApple && !!segments?.some((s) => 'file' in s);

  const [metrics, setMetrics] = useState<Metrics | null>(null);
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!active || !el) return;
    const read = () => {
      const cs = getComputedStyle(el);
      const border = (side: 'Left' | 'Right') => parseFloat(cs[`border${side}Width`]) || 0;
      setMetrics({
        font: `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`,
        fontSize: parseFloat(cs.fontSize) || 16,
        color: cs.color,
        letterSpacing: cs.letterSpacing,
        lineHeight: cs.lineHeight,
        paddingLeft: (parseFloat(cs.paddingLeft) || 0) + border('Left'),
        paddingRight: (parseFloat(cs.paddingRight) || 0) + border('Right'),
        textAlign: cs.textAlign,
      });
    };
    read();
    // The font size steps at the sm breakpoint (text-base -> text-xs), and the
    // web font may still be swapping in on first paint.
    const ro = new ResizeObserver(read);
    ro.observe(el);
    document.fonts?.ready.then(read).catch(() => {});
    return () => ro.disconnect();
  }, [active, className]);

  // Follow the input's own horizontal scroll. There is no single event for
  // "the text moved", so listen to everything that can move it.
  useLayoutEffect(() => {
    const el = inputRef.current;
    const content = contentRef.current;
    if (!active || !el || !content) return;
    const sync = () => {
      content.style.transform = `translateX(${-el.scrollLeft}px)`;
    };
    sync();
    const raf = requestAnimationFrame(sync);
    const events = ['scroll', 'input', 'keydown', 'keyup', 'select', 'click', 'focus', 'blur'];
    const later = () => requestAnimationFrame(sync);
    events.forEach((e) => el.addEventListener(e, later));
    document.addEventListener('selectionchange', later);
    return () => {
      cancelAnimationFrame(raf);
      events.forEach((e) => el.removeEventListener(e, later));
      document.removeEventListener('selectionchange', later);
    };
  });

  const showMirror = active && metrics && segments;

  return (
    <span className={`relative block ${wrapperClassName ?? ''}`}>
      <input
        ref={inputRef}
        value={value}
        className={`relative w-full ${className ?? ''}`}
        style={
          showMirror
            ? ({ ...style, WebkitTextFillColor: 'transparent' } as React.CSSProperties)
            : style
        }
        {...rest}
      />
      {showMirror && (
        <span
          aria-hidden
          // Over the input, not under it: a field with an opaque background
          // (.input-field) would hide anything beneath. It draws only glyphs,
          // so the caret and selection underneath stay visible.
          className="pointer-events-none absolute inset-0 z-[1] flex items-center overflow-hidden whitespace-pre"
          style={{
            font: metrics.font,
            color: metrics.color,
            letterSpacing: metrics.letterSpacing,
            lineHeight: metrics.lineHeight,
            paddingLeft: metrics.paddingLeft,
            paddingRight: metrics.paddingRight,
            justifyContent:
              metrics.textAlign === 'center'
                ? 'center'
                : metrics.textAlign === 'right' || metrics.textAlign === 'end'
                  ? 'flex-end'
                  : 'flex-start',
          }}
        >
          <span ref={contentRef} className="inline-block whitespace-pre will-change-transform">
            {segments.map((s, i) => {
              if ('text' in s) return <React.Fragment key={i}>{s.text}</React.Fragment>;
              const w = nativeWidth(metrics.font, s.char);
              const size = Math.min(Math.round(metrics.fontSize * 1.2), Math.max(w, 1));
              return (
                <span
                  key={i}
                  className="inline-flex items-center justify-center align-middle"
                  style={{
                    width: w,
                    height: metrics.lineHeight === 'normal' ? undefined : metrics.lineHeight,
                  }}
                >
                  <img
                    src={lib!.url(s.file)}
                    alt=""
                    width={size}
                    height={size}
                    draggable={false}
                    style={{ width: size, height: size }}
                  />
                </span>
              );
            })}
          </span>
        </span>
      )}
    </span>
  );
});

export default AppleEmojiInput;
