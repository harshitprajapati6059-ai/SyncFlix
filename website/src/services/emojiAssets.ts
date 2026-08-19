/**
 * Apple emoji artwork: where it comes from, and getting it here early.
 *
 * Every emoji in the app is an Apple PNG served per glyph from jsDelivr (see
 * AppleEmojiText and EmojiPickerButton). Fetched on demand that means the first
 * emoji anyone sends pays for a DNS lookup, a TLS handshake and an image, and
 * the first tap on the picker pays for its JavaScript chunk on top - which is
 * the pause you feel before the panel fills in.
 *
 * None of that has to happen at the moment of the tap. warmEmojiAssets pulls
 * the picker's code and the artwork the room is most likely to need while the
 * page is idle, so by the time anyone opens chat or throws a reaction the
 * browser is serving both from cache. Paired with the preconnect in the root
 * layout, which opens the connection before there is anything to put on it.
 */

/** Same host and size the picker uses; anything else would warm the wrong cache. */
const APPLE_CDN = 'https://cdn.jsdelivr.net/npm/emoji-datasource-apple/img/apple/64';

/**
 * Everything on a one-tap row: the call's reaction bar and the chat's reaction
 * row, together. Kept here rather than imported from the two components so
 * warming does not have to pull in the surfaces that draw them.
 */
export const QUICK_REACTION_EMOJI = ['👍', '❤️', '😂', '🎉', '👏', '😮', '😢', '🔥'];

// An emoji sequence maps to one file name forever, so this is safe to keep for
// the life of the page rather than recomputing per render.
const unifiedCache = new Map<string, string>();

/** The dataset's name for an emoji: its code points, hyphenated, lower case hex. */
export function toUnified(sequence: string): string {
  const cached = unifiedCache.get(sequence);
  if (cached) return cached;
  const unified = Array.from(sequence)
    .map((char) => char.codePointAt(0)!.toString(16))
    .join('-');
  unifiedCache.set(sequence, unified);
  return unified;
}

export function appleEmojiUrl(sequence: string): string {
  return appleEmojiUrlFromUnified(toUnified(sequence));
}

/**
 * The same artwork, addressed by a unified name that has already been computed.
 *
 * AppleEmojiText segments a message into unified names once and caches them, so
 * it has nothing to convert by the time it needs a URL. Going back through
 * appleEmojiUrl would mean re-deriving the sequence it started from.
 */
export function appleEmojiUrlFromUnified(unified: string): string {
  return `${APPLE_CDN}/${unified}.png`;
}

let warmed = false;

/** Fetch at a priority that never competes with video, UI or the call. */
function preload(sequence: string) {
  const img = new Image();
  img.fetchPriority = 'low';
  img.decoding = 'async';
  img.src = appleEmojiUrl(sequence);
}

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
    new Set([...QUICK_REACTION_EMOJI, ...extra]).forEach(preload);
  };

  // Idle, so a room that is still connecting, negotiating a call or loading a
  // video gets the network to itself first.
  if (typeof window.requestIdleCallback === 'function')
    window.requestIdleCallback(run, { timeout: 4000 });
  else window.setTimeout(run, 1500); // Safari, which still has no idle callback.
}
