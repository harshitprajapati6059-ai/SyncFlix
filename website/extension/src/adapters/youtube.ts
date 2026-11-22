/**
 * YouTube adapter (v1 platform).
 *
 * YouTube is a single-page app: navigating between videos never reloads the
 * page, and the player may replace its <video> element. It fires a custom
 * `yt-navigate-finish` event on the document after every SPA navigation.
 */

import type { PlatformAdapter, VideoInfo } from './types';

/** Extract the video id from any YouTube page URL shape. */
function parseVideoId(loc: Location): string | null {
  const v = new URLSearchParams(loc.search).get('v');
  if (v) return v;
  // /shorts/ID, /embed/ID, /live/ID
  const match = loc.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{6,})/);
  return match ? match[1] : null;
}

export const youtubeAdapter: PlatformAdapter = {
  platform: 'YouTube',

  matches(hostname) {
    return /(^|\.)youtube\.com$/.test(hostname);
  },

  findVideo() {
    // No video id means no video page - the home feed, search, a channel. Those
    // pages still hold players: hover previews autoplay thumbnails in their own
    // `video.html5-main-video`, which a bare selector would adopt, so the room
    // would sync against whatever thumbnail the mouse last crossed.
    if (!parseVideoId(window.location)) return null;
    // Shorts run in a player of their own; the watch page's #movie_player can
    // linger hidden behind them, paused on the last video watched.
    if (window.location.pathname.startsWith('/shorts/')) {
      return document.querySelector<HTMLVideoElement>('#shorts-player video');
    }
    return (
      document.querySelector<HTMLVideoElement>('#movie_player video.html5-main-video') ??
      document.querySelector<HTMLVideoElement>('#movie_player video')
    );
  },

  getVideoInfo(): VideoInfo {
    const videoId = parseVideoId(window.location);
    return {
      videoId,
      // Canonical watch URL - shorts/embed ids play fine on the watch page.
      videoUrl: videoId ? `https://www.youtube.com/watch?v=${videoId}` : null,
    };
  },

  onNavigation(callback) {
    document.addEventListener('yt-navigate-finish', callback);
  },

  // YouTube plays its ads in the very same <video> element as the video, with
  // the ad's own timeline: a pre-roll reports 0:00-0:15 under the real video's
  // id. Without this the host's heartbeat broadcast the ad's position and
  // dragged every viewer back to the start of the video. The player root
  // carries `ad-showing` (and `ad-interrupting` for mid-rolls) for the length
  // of a break - long-standing classes every ad-aware YouTube tool keys off.
  isAdPlaying() {
    return (
      document.querySelector(
        '#movie_player.ad-showing, #movie_player.ad-interrupting, #shorts-player.ad-showing'
      ) !== null
    );
  },
};
