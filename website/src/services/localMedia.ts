/**
 * Local-file playback support: identity, grouping and browser capability.
 *
 * The rule this file exists to serve: SyncFlix syncs clocks, not video. A file
 * picked here is read straight off this machine's disk into a <video> element
 * and never goes near the network, so everyone watching needs their own copy.
 * What travels between peers is the *identity* derived below, which is only
 * useful for answering one question - "are we watching the same thing?"
 */

import type { LocalMediaFile, LocalQualityOption } from '@/types/room';

/** Extensions worth attempting. Anything else is not a video and is refused. */
const VIDEO_EXTENSIONS = /\.(mp4|m4v|webm|ogv|ogg|mov|mkv|avi|wmv|flv|ts|m2ts|mpg|mpeg|3gp)$/i;

/**
 * Why this file cannot be played, or null when it is worth attempting.
 *
 * Deliberately only screens out things that are not video at all. It does NOT
 * judge containers: this file used to blocklist .mkv on the belief that Chrome
 * refuses the container, and that is simply false - Chrome demuxes Matroska and
 * plays an H.264/AAC .mkv exactly as it plays the same streams in .mp4. The
 * blocklist rejected working files, which is a worse failure than letting a
 * doomed one fail honestly.
 *
 * What a file actually supports cannot be known from its name - the container
 * and the codecs inside it are separate questions, and only the browser can
 * answer the second. So we attempt, and diagnose afterwards from the element's
 * own error. See `probeFile` and `containerAdvice`.
 */
export function unplayableReason(file: File): string | null {
  if (!VIDEO_EXTENSIONS.test(file.name)) {
    return 'That does not look like a video file. Pick a video such as .mp4, .mkv, .webm or .mov.';
  }
  return null;
}

/** Lowercased extension without the dot, or empty string when there is none. */
export function fileExtension(name: string): string {
  const match = name.match(/\.([a-z0-9]+)$/i);
  return match ? match[1].toLowerCase() : '';
}

/**
 * What to tell someone whose file genuinely failed to open.
 *
 * Reached only after the browser has actually tried and failed, never as a
 * prediction. The ffmpeg line is the real fix in every case - a container swap
 * where the codecs are supported, a re-encode where they are not - and naming
 * the file makes it a command they can paste rather than a template to adapt.
 */
export function containerAdvice(fileName: string): string {
  const ext = fileExtension(fileName);
  const quoted = `"${fileName}"`;
  // Containers browsers have no demuxer for at all. The fix is a remux, which
  // is lossless and takes seconds.
  if (ext === 'avi' || ext === 'wmv' || ext === 'flv' || ext === 'mpg' || ext === 'mpeg') {
    return `Your browser has no support for .${ext} files. Repackage it as .mp4 - this is lossless and takes seconds: ffmpeg -i ${quoted} -c copy "output.mp4"`;
  }
  // Everything else that reaches here opened as a container but could not be
  // decoded, so the codecs inside are the problem rather than the wrapper.
  return `Your browser could not decode this file. The video inside it is likely HEVC/H.265 or another codec this machine has no support for. Converting it to H.264 fixes it: ffmpeg -i ${quoted} -c:v libx264 -crf 18 -c:a aac "output.mp4"`;
}

/**
 * Strip the scene-release noise a filename carries so two people's copies of
 * the same episode land on the same title.
 *
 * Deliberately aggressive: resolution, codec, source and group tags are exactly
 * what differ between two rips that should still match. What survives is
 * roughly "show name + episode number", which is what we want to compare.
 */
export function normalizeTitle(fileName: string): string {
  return (
    fileName
      .replace(VIDEO_EXTENSIONS, '')
      // Bracketed/parenthesised tags: [group], (2019), {flags}
      .replace(/[[({][^\])}]*[\])}]/g, ' ')
      // Quality, source, codec and audio tags anywhere in the name.
      .replace(
        /\b(2160p|1440p|1080p|720p|480p|360p|4k|uhd|hdr10?|dolby\s*vision|dv|sdr|10bit|8bit|x264|x265|h\.?264|h\.?265|hevc|avc|av1|vp9|web-?dl|web-?rip|bluray|blu-?ray|bdrip|brrip|hdtv|dvdrip|remux|proper|repack|extended|uncut|dual|multi|aac|ac3|eac3|dts(-hd)?|truehd|atmos|ddp?5\.?1|5\.1|7\.1|2\.0)\b/gi,
        ' '
      )
      // Separators become spaces.
      .replace(/[._\-+]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      // Uploader tags, which sit at the *front* where the show name should be.
      // A file passed around a Telegram channel or an indexing site carries the
      // distributor's handle ("Tg @StreamersHub 1899 S01 E01"), and two people
      // who got the same episode from different channels would otherwise
      // disagree about its title and refuse to sync. Stripped by position and
      // shape rather than by a list of known names.
      .replace(/^(?:tg|telegram)?\s*(?:@[\w-]+\s*)+/i, '')
      .replace(
        /^(?:www\s*)?[\w-]+\s*(?:com|net|org|me|cc|to|xyz|info|in|co|site|link)\s+-?\s*/i,
        ''
      )
      .trim()
      .toLowerCase()
  );
}

/**
 * Season/episode patterns, most specific first.
 *
 * Shared with `showName` so the marker used for identity and the marker used to
 * find where the show name ends can never disagree - they were separate copies
 * once, and the copies drifted.
 *
 * The separator class is the fiddly part: releases write the same thing as
 * S01E01, S01_E01, S01.E01, S01 E01 and S01-E01, and a class that misses one
 * silently drops the episode marker for a whole naming convention - which
 * degrades matching to the full filename and stops two different releases of
 * one episode from syncing at all.
 */
const EPISODE_PATTERNS = [
  /\bs(\d{1,2})[\s.-]*[ex](\d{1,3})\b/i,
  /\bseason[\s.-]*(\d{1,2})[\s.-]*episode[\s.-]*(\d{1,3})\b/i,
  /\b(\d{1,2})x(\d{2,3})\b/i,
];

/**
 * Turn underscores into spaces before matching an episode pattern.
 *
 * Underscore is a *word* character, so `\b` does not see a boundary in
 * "1899_S01_E01" - the marker is invisible to every pattern above, and the file
 * silently falls back to whole-filename identity. Telegram and many indexers
 * name files exactly that way, so this is the common case rather than an
 * exotic one.
 */
function forMatching(text: string): string {
  return text.replace(/_/g, ' ');
}

/**
 * Episode marker (season+episode) when the name carries one.
 *
 * This is the strongest matching signal there is: two files agreeing on
 * "s01e04" are the same episode regardless of how differently they are named,
 * and two disagreeing are definitely not - worth catching before a room spends
 * ten minutes wondering why the subtitles do not line up.
 */
export function parseEpisode(fileName: string): string | null {
  const text = forMatching(fileName);
  for (const re of EPISODE_PATTERNS) {
    const m = text.match(re);
    if (m) return `s${Number(m[1])}e${Number(m[2])}`;
  }
  return null;
}

/**
 * The show name: everything in a normalised title *before* the episode marker.
 *
 * Taking the prefix rather than deleting the marker is what makes two different
 * releases of one episode agree. Release-group and encoder tags cluster after
 * the episode number - "severance s02e03 atvp hdr ntb" against "severance s02e03
 * rarbg" - and no blocklist catches them all, since a group can name itself
 * anything at all. Everything after the marker is junk by position, which is a
 * far more reliable signal than trying to recognise it by name.
 *
 * Falls back to the whole title when there is no marker, which is the right
 * answer for a film or a home video.
 */
function showName(title: string): string {
  const text = forMatching(title);
  let cut = -1;
  for (const re of EPISODE_PATTERNS) {
    const m = text.match(re);
    // Earliest marker wins: a name carrying two of them ("1899 S01E01 ... 1x01")
    // should end the show name at the first, not the last.
    if (m?.index !== undefined && (cut === -1 || m.index < cut)) cut = m.index;
  }
  const prefix = cut === -1 ? title : title.slice(0, cut);
  return prefix.replace(/\s+/g, ' ').trim();
}

/** Small, stable, non-cryptographic hash (FNV-1a). Ids only ever need to match. */
function hash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * The id that gates every sync event for this file.
 *
 * Built from the episode marker when there is one and the normalised title
 * otherwise - and deliberately NOT from size or duration. Two people with
 * different rips of the same episode must land on the same id, or the room
 * would refuse to sync them at all; their files differing in length is a
 * warning to show (see `compareDuration`), not a reason to disconnect them.
 */
export function localVideoId(fileName: string): string {
  const episode = parseEpisode(fileName);
  const title = normalizeTitle(fileName);
  // Keep the title in the id even when an episode marker exists, so two
  // different shows' S01E01 do not collide.
  const basis = episode ? `${showName(title)}|${episode}` : title;
  return `local:${hash(basis)}`;
}

/**
 * True for an id minted by `localVideoId`.
 *
 * The room carries one video id whichever source produced it, so this is how a
 * viewer tells "the host is playing a file" from "the host is playing a YouTube
 * link" - and how the YouTube embed avoids being handed a local id it would
 * try, and fail, to load as a video.
 */
export function isLocalVideoId(videoId: string | null | undefined): boolean {
  return typeof videoId === 'string' && videoId.startsWith('local:');
}

/** Subtitle files the player can attach. */
export const SUBTITLE_EXTENSIONS = /\.(srt|vtt)$/i;

/**
 * Turn an .srt or .vtt file's text into WebVTT, the only format <track> reads.
 *
 * SRT differs from VTT in three ways that matter: no header, a comma rather
 * than a dot before the milliseconds, and numeric cue counters (which VTT
 * tolerates as cue ids, so they can stay). A file that is already VTT passes
 * through untouched.
 */
export function subtitlesToVtt(text: string): string {
  const body = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  if (/^WEBVTT/.test(body)) return body;
  const converted = body.replace(
    /(\d{1,2}:\d{2}:\d{2}),(\d{3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}),(\d{3})/g,
    '$1.$2 --> $3.$4'
  );
  return `WEBVTT\n\n${converted}`;
}

/** "2160p" / "1080p" / ... from a pixel height, snapped to the nearest standard. */
export function qualityLabel(height: number): string {
  if (!height) return 'Unknown';
  const LADDER = [4320, 2160, 1440, 1080, 720, 480, 360, 240];
  const nearest = LADDER.reduce((best, step) =>
    Math.abs(step - height) < Math.abs(best - height) ? step : best
  );
  // Only snap when it is genuinely close; anamorphic or cropped sources should
  // report what they actually are rather than being forced onto the ladder.
  return Math.abs(nearest - height) <= nearest * 0.08 ? `${nearest}p` : `${height}p`;
}

/** Approximate overall bitrate in Mbps. 0 when duration is not known yet. */
export function bitrateMbps(size: number, duration: number): number {
  if (!duration || duration <= 0) return 0;
  return (size * 8) / duration / 1_000_000;
}

/** Human-readable size, for the file readout. */
export function formatSize(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
  if (bytes >= 1_000_000) return `${Math.round(bytes / 1_000_000)} MB`;
  return `${Math.round(bytes / 1000)} KB`;
}

/** Title-cased name for display, from the filename. */
export function displayTitle(fileName: string): string {
  const normalized = normalizeTitle(fileName);
  const episode = parseEpisode(fileName);
  const base = episode ? showName(normalized) : normalized;
  const titled = base.replace(/\b\w/g, (c) => c.toUpperCase()).trim();
  if (!titled) return fileName;
  return episode ? `${titled} - ${episode.toUpperCase()}` : titled;
}

/**
 * Read a picked file's metadata without committing it to the player.
 *
 * Resolves even on failure - with duration 0 - because a file whose metadata
 * will not load is still worth mounting: the element's own error event produces
 * a far better message than anything guessed from here.
 */
export function probeFile(file: File): Promise<LocalMediaFile> {
  const objectUrl = URL.createObjectURL(file);
  const base: LocalMediaFile = {
    videoId: localVideoId(file.name),
    title: displayTitle(file.name),
    fileName: file.name,
    size: file.size,
    duration: 0,
    height: 0,
    width: 0,
    objectUrl,
    file,
    readable: false,
  };

  return new Promise((resolve) => {
    const probe = document.createElement('video');
    probe.preload = 'metadata';
    probe.muted = true;
    let settled = false;
    let timer = 0;

    const finish = (info: Partial<LocalMediaFile>) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      probe.onloadedmetadata = null;
      probe.onerror = null;
      probe.removeAttribute('src');
      probe.load(); // release the decoder the probe took
      resolve({ ...base, ...info });
    };

    probe.onloadedmetadata = () =>
      finish({
        duration: Number.isFinite(probe.duration) ? probe.duration : 0,
        height: probe.videoHeight,
        width: probe.videoWidth,
        // Metadata parsed and real dimensions came back: the browser both
        // opened the container and understood the video stream inside it.
        readable: probe.videoHeight > 0,
      });
    probe.onerror = () => finish({ readable: false });
    // A file the browser cannot demux may never fire either event. Generous,
    // because a large MP4 whose index sits at the *end* of the file (common for
    // camera footage and some encoders) makes the browser read to the tail
    // before metadata exists - slow on an external or network drive, and a
    // short cutoff rejected files that play perfectly.
    timer = window.setTimeout(() => finish({ readable: false }), 20_000);
    probe.src = objectUrl;
  });
}

/**
 * Build the quality menu from every file loaded for one videoId.
 *
 * Sorted tallest-first to match every player people already use, and
 * de-duplicated by height: two files that are both 1080p are not a choice worth
 * offering, so the larger (higher bitrate) one wins.
 */
export function buildQualityOptions(files: LocalMediaFile[]): LocalQualityOption[] {
  const byHeight = new Map<number, LocalMediaFile>();
  for (const file of files) {
    const existing = byHeight.get(file.height);
    if (!existing || file.size > existing.size) byHeight.set(file.height, file);
  }
  return [...byHeight.values()]
    .sort((a, b) => b.height - a.height)
    .map((file) => ({
      id: file.videoId,
      label: qualityLabel(file.height),
      height: file.height,
      bitrateMbps: bitrateMbps(file.size, file.duration),
      file,
    }));
}

/** How far two people's copies disagree, and whether it is worth warning about. */
export interface FileComparison {
  /** Seconds of difference in length. */
  deltaSeconds: number;
  /** True when the gap is big enough to drift the room noticeably. */
  mismatched: boolean;
}

/**
 * Compare our file against the host's reported duration.
 *
 * Two seconds is the threshold because it is where the drift becomes visible
 * against the sync engine's own correction window - below it, normal correction
 * absorbs the difference; above it, one side is permanently chasing the other
 * and the gap never closes no matter how well the clock syncs.
 */
export function compareDuration(ours: number, theirs: number): FileComparison {
  const deltaSeconds = Math.abs(ours - theirs);
  return { deltaSeconds, mismatched: ours > 0 && theirs > 0 && deltaSeconds > 2 };
}
