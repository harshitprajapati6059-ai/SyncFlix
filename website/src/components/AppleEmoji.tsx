'use client';

import React, { useMemo } from 'react';
import emojiRegexFn from 'emoji-regex';
import { emojiFileFor, appleEmojiUrlFromFile } from '@/services/emojiAssets';

// `char` is the emoji as it was typed. It rides along so the <img> can carry it
// as alt text: it keeps the emoji in what a screen reader announces and in what
// a copy takes.
type Segment = { text: string } | { file: string; char: string };

// Same text -> same segments every time; cache per distinct body so re-renders
// triggered by unrelated state (e.g. typing in the chat input) don't re-scan
// every previously-sent message. Bounded so a long session can't grow it forever.
const segmentsCache = new Map<string, Segment[]>();
const SEGMENTS_CACHE_MAX = 2000;

export function segmentEmojiText(text: string): Segment[] {
  const cached = segmentsCache.get(text);
  if (cached) return cached;

  const segments: Segment[] = [];
  const regex = emojiRegexFn();
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  const pushText = (t: string) => {
    const last = segments[segments.length - 1];
    if (last && 'text' in last) last.text += t;
    else segments.push({ text: t });
  };

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) pushText(text.slice(lastIndex, match.index));
    const file = emojiFileFor(match[0]);
    // No Apple art for it (newer than the dataset): the glyph itself is the
    // only thing left to show.
    if (file) segments.push({ file, char: match[0] });
    else pushText(match[0]);
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) pushText(text.slice(lastIndex));

  if (segmentsCache.size >= SEGMENTS_CACHE_MAX) segmentsCache.clear();
  segmentsCache.set(text, segments);
  return segments;
}

/** Cheap pre-check so plain text never pays for segmenting. */
const MAYBE_EMOJI = /[©®‼-㊙️⃣\ud83c-\ud83e]/;
export function mayContainEmoji(text: string): boolean {
  return MAYBE_EMOJI.test(text);
}

export function AppleEmojiImg({
  file,
  char,
  size,
  className = 'align-[-0.2em]',
}: {
  file: string;
  char: string;
  size: number;
  className?: string;
}) {
  return (
    <img
      src={appleEmojiUrlFromFile(file)}
      alt={char}
      width={size}
      height={size}
      // Eager and same-origin: an emoji is a few KB from a connection the page
      // already holds, and lazy loading only added a scroll-dependent delay.
      decoding="async"
      draggable={false}
      className={`inline-block shrink-0 select-text ${className}`}
      style={{ width: size, height: size }}
    />
  );
}

/**
 * Renders arbitrary text, swapping any emoji it contains for Apple emoji
 * images, so emoji look the same (Apple's set) on every OS and browser instead
 * of the platform's own emoji font. Used for every piece of user text the app
 * shows - messages, names, reactions, toasts.
 */
export const AppleEmojiText = React.memo(function AppleEmojiText({
  text,
  size = 16,
  className,
}: {
  text: string | null | undefined;
  size?: number;
  className?: string;
}) {
  const value = text ?? '';
  const nodes = useMemo(() => {
    if (!mayContainEmoji(value)) return value;
    return segmentEmojiText(value).map((segment, i) =>
      'text' in segment ? (
        <React.Fragment key={`t-${i}`}>{segment.text}</React.Fragment>
      ) : (
        <AppleEmojiImg key={`e-${i}`} file={segment.file} char={segment.char} size={size} />
      )
    );
  }, [value, size]);

  if (className === undefined && typeof nodes === 'string') return <>{nodes}</>;
  return <span className={className}>{nodes}</span>;
});
