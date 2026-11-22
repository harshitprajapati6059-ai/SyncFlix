/**
 * Apple emoji artwork: where it comes from, and getting it here early.
 *
 * Every emoji in the app is an Apple PNG served from our own origin (copied out
 * of emoji-datasource-apple by scripts/sync-emoji.mjs). It used to come from
 * jsDelivr, and the first emoji in a room paid for a third-party DNS lookup, a
 * TLS handshake and a cold CDN edge before it could paint - the blank-then-pop
 * you could see in chat. Same-origin, it rides the connection the page already
 * has, and the versioned folder lets it be cached forever.
 *
 * warmEmojiAssets pulls the picker's code and the artwork the room is most
 * likely to need while the page is idle, so by the time anyone opens chat or
 * throws a reaction the browser is serving both from memory.
 */
import { EMOJI_FILES, EMOJI_SET_PATH, EMOJI_WARM } from './emojiIndex.generated';

/**
 * Everything on a one-tap row: the call's reaction bar and the chat's reaction
 * row, together. Kept here rather than imported from the two components so
 * warming does not have to pull in the surfaces that draw them.
 */
export const QUICK_REACTION_EMOJI = ['👍', '❤️', '😂', '🎉', '👏', '😮', '😢', '🔥'];

const FE0F = 0xfe0f;

/**
 * Lookup key for an emoji: its code points minus any U+FE0F, in bare hex.
 *
 * The variation selector is the inconsistent part of emoji text. A keyboard may
 * send "❤" or "❤️", Windows' panel and the picker disagree about "☺️", and the
 * dataset only has a file under one spelling. Keying without it lets every
 * spelling find the same artwork.
 */
function keyOfCodePoints(points: number[]): string {
  return points
    .filter((p) => p !== FE0F)
    .map((p) => p.toString(16))
    .join('-');
}

let fileByKey: Map<string, string> | null = null;
function index(): Map<string, string> {
  if (fileByKey) return fileByKey;
  fileByKey = new Map();
  for (const name of EMOJI_FILES.split('|')) {
    const key = keyOfCodePoints(name.split('-').map((h) => parseInt(h, 16)));
    // First spelling wins; the dataset never has two files for one key.
    if (!fileByKey.has(key)) fileByKey.set(key, name);
  }
  return fileByKey;
}

// An emoji sequence maps to one file forever, so cache for the page's life.
const fileCache = new Map<string, string | null>();

/**
 * The artwork file name for an emoji as typed, or null when the Apple set has
 * no art for it (a sequence newer than the dataset, or text emoji-regex matched
 * that is not really an emoji).
 */
export function emojiFileFor(sequence: string): string | null {
  const cached = fileCache.get(sequence);
  if (cached !== undefined) return cached;
  const points = Array.from(sequence).map((c) => c.codePointAt(0)!);
  const map = index();
  let file = map.get(keyOfCodePoints(points)) ?? null;
  // A ZWJ sequence the set lacks often has its first emoji alone (e.g. a new
  // family combination): better that than a native glyph in the middle of
  // Apple art. Only falls back when the lead is itself an emoji with art.
  if (!file && points.includes(0x200d)) {
    const lead = points.slice(0, points.indexOf(0x200d));
    file = map.get(keyOfCodePoints(lead)) ?? null;
  }
  fileCache.set(sequence, file);
  return file;
}

export function appleEmojiUrlFromFile(file: string): string {
  return `${EMOJI_SET_PATH}/${file}.png`;
}

/** URL for an emoji as typed, or null when there is no Apple art for it. */
export function appleEmojiUrl(sequence: string): string | null {
  const file = emojiFileFor(sequence);
  return file ? appleEmojiUrlFromFile(file) : null;
}

/** The picker addresses art by the dataset's own unified name. */
export function appleEmojiUrlFromUnified(unified: string): string {
  return appleEmojiUrlFromFile(unified.toLowerCase());
}

/**
 * URLs whose image has finished loading in this page. An <img> for one of these
 * paints in the same frame it mounts, so AppleEmojiText can skip its fade-in.
 */
export const loadedEmojiUrls = new Set<string>();
// Held so the decoded bitmaps are not collected while the page lives.
const keepAlive: HTMLImageElement[] = [];

function preloadUrl(url: string) {
  if (loadedEmojiUrls.has(url)) return;
  const img = new Image();
  img.fetchPriority = 'low';
  img.decoding = 'async';
  img.onload = () => loadedEmojiUrls.add(url);
  img.src = url;
  keepAlive.push(img);
}

/** Start loading an emoji's art now, e.g. the moment it is typed or picked. */
export function preloadEmoji(sequence: string) {
  if (typeof window === 'undefined') return;
  const url = appleEmojiUrl(sequence);
  if (url) preloadUrl(url);
}

let warmed = false;

/**
 * Warm the emoji pack in the background. Safe to call from anywhere, any number
 * of times: the first call does the work and the rest return.
 *
 * @param extra Emoji beyond the quick rows worth having ready, e.g. ones
 *              already on screen in a message.
 */
export function warmEmojiAssets(extra: string[] = []) {
  if (warmed || typeof window === 'undefined') return;
  warmed = true;

  const run = () => {
    // The picker's chunk, so opening the panel is a render rather than a
    // download. Failure here is not worth reporting: the dynamic import in
    // EmojiPickerButton will simply try again when the panel is opened.
    void import('emoji-picker-react').catch(() => {});
    new Set([...QUICK_REACTION_EMOJI, ...extra]).forEach(preloadEmoji);
    // Then the picker's first page, in small idle slices so a room that is
    // busy connecting a call never feels it.
    const rest = EMOJI_WARM.split('|');
    const slice = () => {
      rest.splice(0, 16).forEach((f) => preloadUrl(appleEmojiUrlFromFile(f)));
      if (rest.length) schedule(slice);
    };
    schedule(slice);
  };

  schedule(run, 4000);
}

function schedule(fn: () => void, timeout = 2000) {
  // Idle, so a room that is still connecting, negotiating a call or loading a
  // video gets the network to itself first.
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(fn, { timeout });
  else window.setTimeout(fn, 300); // Safari, which still has no idle callback.
}
