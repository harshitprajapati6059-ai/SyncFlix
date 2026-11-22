/**
 * Cheap pre-check so plain text never pays for emoji segmenting - and, in a
 * text field, never pulls in the emoji data at all. False positives are fine
 * (the segmenter decides); false negatives are not, so the ranges are broad.
 */
// eslint-disable-next-line no-misleading-character-class
const MAYBE_EMOJI = new RegExp('[\u00a9\u00ae\u203c-\u3299\ufe0f\u20e3\ud83c-\ud83e]');

export function mayContainEmoji(text: string): boolean {
  return MAYBE_EMOJI.test(text);
}
