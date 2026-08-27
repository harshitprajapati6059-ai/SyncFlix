/**
 * Netflix adapter.
 *
 * Netflix is a single-page app like YouTube, but with three platform quirks:
 *   - It exposes no navigation event (nothing like `yt-navigate-finish`), so
 *     the engine's 1 s poll is the primary navigation detector; popstate is
 *     wired up only to catch back/forward a beat faster.
 *   - The <video> element must not be driven directly: writing currentTime
 *     stalls or errors the player, and play()/pause() behind Netflix's back get
 *     reverted by its own state machine. All three go through Netflix's
 *     internal player API via the main-world script (netflix-page.ts).
 *   - The ad-supported tier stitches ads into the same element and timeline
 *     (server-side insertion - there is no separate ad player to swap in and
 *     out of) - see `isAdPlaying`.
 */

import { NETFLIX_CMD_TYPE, type NetflixCommand, type NetflixCommandMessage } from '../messages';
import type { PlatformAdapter, VideoInfo } from './types';

/** Post a playback command to the main-world script (netflix-page.ts). */
function command(action: NetflixCommand, timeMs?: number): void {
  const msg: NetflixCommandMessage = { type: NETFLIX_CMD_TYPE, action, timeMs };
  window.postMessage(msg, window.location.origin);
}

/** Extract the title id from a /watch/<id> URL, null elsewhere on the site. */
function parseVideoId(loc: Location): string | null {
  const match = loc.pathname.match(/^\/watch\/(\d+)/);
  return match ? match[1] : null;
}

/**
 * Netflix's ad countdown ("0:14" beside the controls, ads left this break) is
 * the only on-screen sign an ad break is playing - unlike Prime Video, Netflix
 * stitches the ad into the same stream server-side, so there is no separate ad
 * player or badge with a documented class name, and no skip button to key off.
 *
 * The class below is Netflix's own build hash for that countdown element, not
 * a name Netflix publishes - reverse-engineered the same way every third-party
 * Netflix ad-skipper has to (there is no public API for this). It is expected
 * to rot the next time Netflix ships a new player build. That is an accepted
 * trade: a miss just means an ad's position is broadcast as if it were the
 * show's - exactly what happened before this existed - never a false positive
 * that goes quiet on real content. `[class*=]` rather than an exact match, so
 * a hash that grows a suffix in a later build still matches its prefix.
 */
function netflixAdCountdownVisible(): boolean {
  const el = document.querySelector<HTMLElement>('span[class*="mmvz9h"]');
  return !!el && el.getClientRects().length > 0 && /\d/.test(el.textContent ?? '');
}

export const netflixAdapter: PlatformAdapter = {
  platform: 'Netflix',

  matches(hostname) {
    return /(^|\.)netflix\.com$/.test(hostname);
  },

  findVideo() {
    // Only the /watch page hosts the real player; browse pages autoplay muted
    // trailer <video>s that must never be adopted for sync.
    if (!parseVideoId(window.location)) return null;
    return (
      document.querySelector<HTMLVideoElement>('.watch-video video') ??
      document.querySelector<HTMLVideoElement>('video')
    );
  },

  getVideoInfo(): VideoInfo {
    const videoId = parseVideoId(window.location);
    return {
      videoId,
      videoUrl: videoId ? `https://www.netflix.com/watch/${videoId}` : null,
    };
  },

  onNavigation(callback) {
    window.addEventListener('popstate', callback);
  },

  seek(seconds) {
    command('seek', Math.round(seconds * 1000));
  },

  play() {
    command('play');
  },

  pause() {
    command('pause');
  },

  // Netflix re-asserts its own playback rate, so a ±5 % drift nudge either gets
  // wiped (no correction) or sticks (permanent drift). Drift is corrected by
  // seeking instead.
  canNudgeRate: false,

  isAdPlaying() {
    return netflixAdCountdownVisible();
  },

  // Netflix is a DRM platform, and a transformed page cannot show protected
  // video: Chrome loses the protected overlay path and paints the picture
  // black while the audio plays on. It also does not need the transform - its
  // player is absolutely positioned against a relatively positioned <body>, so
  // it already measures the narrowed document rather than the window. See
  // avoidRootTransform.
  avoidRootTransform: true,

  // Newer Netflix player builds pin the player view to the viewport rather than
  // to the document, so narrowing <html> no longer narrows it: it keeps its full
  // width, its right third slides under the panel, and `overflow-x: hidden` on
  // <html> clips it - the picture reads as "cut off" on the right.
  //
  // The fix is to size the player box explicitly to the width the page actually
  // has left - `calc(100vw - <panel width>)` - and pin it to the left edge. That
  // holds whether the box is `position: fixed` (calc against the viewport) or
  // absolute (already inside the narrowed document, where the calc still lands
  // right). The <video> then fills that box with `object-fit: contain`, so the
  // frame is letterboxed inside the visible slice with nothing cropped.
  //
  // `--syncflix-sidebar-width` is set on <html> by the sidebar host while
  // docked; the fallback keeps the rule sane for the one frame before it lands.
  // What the sheet must NOT do is touch the <video>'s own left/top: Netflix
  // centres it with left/top 50% plus translate(-50%, -50%), and zeroing the
  // offsets leaves the translate behind, throwing most of the frame off screen.
  dockedCss: `
    .watch-video,
    .watch-video--player-view,
    .watch-video--playback-container,
    .nf-player-container {
      width: calc(100vw - var(--syncflix-sidebar-width, 380px)) !important;
      max-width: calc(100vw - var(--syncflix-sidebar-width, 380px)) !important;
      left: 0 !important;
      right: auto !important;
    }
    .watch-video video {
      width: 100% !important;
      height: 100% !important;
      object-fit: contain !important;
    }
    /* Subtitles are laid out in pixels against the old width. */
    .player-timedtext {
      width: calc(100vw - var(--syncflix-sidebar-width, 380px)) !important;
      left: 0 !important;
    }
  `,
};
