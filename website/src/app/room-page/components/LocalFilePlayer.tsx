'use client';

/**
 * File playback - the host picks a file, the room watches it together.
 *
 * The host plays the file straight off disk through a blob: URL, at full
 * original quality. Everyone else receives the same bytes directly from the
 * host's browser while they watch (see services/fileShare) - no upload to a
 * server, no transcode, no bitrate ladder - and plays them through the same
 * <video> element from a stream URL. A viewer who already has the file can
 * play their own copy instead and skip the transfer entirely. Either way, what
 * keeps the room together is the same few dozen bytes of timestamp the other
 * players send.
 *
 * The sync contract mirrors `InPagePlayer` and `extension/src/player.ts`:
 *   - deliberate local actions broadcast PLAY / PAUSE / SEEK / PLAYBACK_SPEED
 *   - position is reported to local state only; the host's heartbeat is the
 *     only thing that puts a clock on the wire
 *   - programmatic changes are suppressed so they do not echo back out
 *
 * Where it differs from the YouTube embed, it differs in our favour: a real
 * media element fires genuine `seeking`/`seeked` events, so none of the
 * embed's seek *inference* is needed, and `playbackRate` is a free continuum
 * rather than YouTube's discrete ladder - so drift is corrected by nudging the
 * rate a few percent, which is invisible, instead of seek-jumping.
 */

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  AudioLines,
  Captions,
  Check,
  ChevronLeft,
  ChevronRight,
  FileVideo,
  Gauge,
  Keyboard,
  Layers,
  Play,
  Plus,
  X,
} from 'lucide-react';
import { useRoom } from '@/context/RoomContext';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import {
  buildQualityOptions,
  compareDuration,
  bitrateMbps,
  formatSize,
  isLocalVideoId,
  probeFile,
  qualityLabel,
  unplayableReason,
  containerAdvice,
  subtitlesToVtt,
  SUBTITLE_EXTENSIONS,
} from '@/services/localMedia';
import { formatRate, offeredStreams, streamIdFor } from '@/services/fileShare';
import type { LocalMediaFile } from '@/types/room';
import { ReceivePanel, ShareStrip, StreamReadout } from './FileStreamPanels';
import PlayerChrome, { SEEK_STEP, SPEED_STEPS, type ChromeMenuPage } from './PlayerChrome';
import { PlayerHeader, SourceActions } from './PlayerFrame';

/** Position poll / local report cadence. Matches the other players. */
const TICK_MS = 1000;
/** How long a programmatic change stays "expected". Must exceed TICK_MS. */
const ECHO_TTL_MS = 3000;
/** Drift beyond this pulls a viewer back toward the host. */
const CORRECT_THRESHOLD = 1.5;
/**
 * Once a nudge is running it holds until drift is this small. Stopping at
 * CORRECT_THRESHOLD instead left every corrected viewer parked a second and a
 * half off the host for good - inside the window, so nothing ever closed it.
 */
const SETTLE_THRESHOLD = 0.3;
/**
 * Drift beyond this is too far to nudge away - a rate tweak would take minutes
 * to close it - so it is seeked instead. Between the two thresholds the rate
 * nudge does the work invisibly.
 */
const HARD_SEEK_THRESHOLD = 4;
/** Minimum gap between corrective seeks, so we never seek-thrash. */
const CORRECT_COOLDOWN_MS = 3000;
/** Rate ceiling while catching up, as a multiple of normal. 5% is inaudible. */
const MAX_NUDGE = 0.05;

const SPEEDS = SPEED_STEPS;

/** Prefix of the platform label a local file puts on the room. See setInPageLocal. */
const LOCAL_PLATFORM_PREFIX = 'Local file - ';

type EchoKind = 'play' | 'pause' | 'seek';
type MenuPage = 'root' | 'quality' | 'speed' | 'audio' | 'subtitles' | 'keys';

/** One entry on the Quality page, whoever is looking at it. */
interface QualityChoice {
  id: string;
  label: string;
  hint?: string;
  selected: boolean;
  onPick: () => void;
}

/** A subtitle file the viewer attached. Like the video, it never leaves the machine. */
interface SubtitleFile {
  id: string;
  label: string;
  /** blob: URL of the WebVTT conversion. Revoked when dropped. */
  url: string;
}

/** Turn a MediaError into something the user can act on. */
function describeMediaError(el: HTMLVideoElement, fileName: string): string {
  const code = el.error?.code;
  switch (code) {
    case MediaError.MEDIA_ERR_DECODE:
      return `Your browser could not decode ${fileName}. The container is supported but the codec inside it is not - HEVC/H.265 on a machine without hardware support is the usual cause. Re-encode to H.264: ffmpeg -i "${fileName}" -c:v libx264 -crf 18 -c:a aac "output.mp4"`;
    case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
      return `Your browser cannot play ${fileName}. Remux or convert it to an .mp4 with H.264 video and AAC audio.`;
    case MediaError.MEDIA_ERR_ABORTED:
      return 'Loading was cancelled.';
    case MediaError.MEDIA_ERR_NETWORK:
      // A blob: URL has no network, so this effectively means the file handle
      // went away - the file was moved or the drive ejected mid-playback.
      return 'The file became unreadable. If it is on an external or network drive, check it is still connected, then pick it again.';
    default:
      return `Something went wrong playing ${fileName}.`;
  }
}

/** The element's duration when it has a real one. */
function knownDuration(el: HTMLVideoElement): number | undefined {
  return Number.isFinite(el.duration) && el.duration > 0 ? el.duration : undefined;
}

/** Subtitle/caption tracks only - chapters and metadata tracks are not for showing. */
function subtitleTracks(el: HTMLVideoElement): TextTrack[] {
  return Array.from(el.textTracks ?? []).filter(
    (t) => t.kind === 'subtitles' || t.kind === 'captions'
  );
}

/** One id per track, shared by the listing and the switcher so they always agree. */
const trackId = (track: TextTrack, index: number) => track.id || `embedded-${index}`;

interface LocalFilePlayerProps {
  /** Switch this player to the other source: a YouTube link. */
  onUseYouTube?: () => void;
}

export default function LocalFilePlayer({ onUseYouTube }: LocalFilePlayerProps = {}) {
  const {
    amHost,
    hostVideo,
    playbackState,
    setInPageLocal,
    clearRoomVideo,
    reportInPagePosition,
    registerPositionSampler,
    subscribeRemoteSync,
    broadcastEvent,
    fileShare,
    hostId: hostUserId,
  } = useRoom();

  // Transfer progress lives in its own store so that only this player, and not
  // the whole room, re-renders as it moves.
  const share = useSyncExternalStore(
    fileShare.subscribe,
    fileShare.getSnapshot,
    fileShare.getSnapshot
  );
  const incoming = share.incoming;
  const outgoing = share.outgoing;

  // A 16:9 box on a narrow screen is too short to hold the settings popover,
  // so below this width it becomes a bottom sheet instead.
  const compactMenu = useMediaQuery('(max-width: 640px)');

  const videoRef = useRef<HTMLVideoElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const gearRef = useRef<HTMLButtonElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const subtitleInputRef = useRef<HTMLInputElement>(null);

  /** Every file loaded this session, newest last. Drives the quality menu. */
  const [files, setFiles] = useState<LocalMediaFile[]>([]);
  /** The one actually mounted. */
  const [active, setActive] = useState<LocalMediaFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [needsGesture, setNeedsGesture] = useState(false);
  const [menu, setMenu] = useState<MenuPage | null>(null);
  const [speed, setSpeed] = useState(1);
  /** Tracks in the mounted file, when the browser exposes them. */
  const [audioTracks, setAudioTracks] = useState<{ id: string; label: string }[]>([]);
  const [textTracks, setTextTracks] = useState<{ id: string; label: string }[]>([]);
  const [activeAudio, setActiveAudio] = useState<string | null>(null);
  const [activeText, setActiveText] = useState<string | null>(null);
  const [subtitles, setSubtitles] = useState<SubtitleFile[]>([]);
  /**
   * The other side's file length, learned from the duration stamped on their
   * play/pause/seek events. Not `playbackState.duration`: that is fed by our
   * *own* position reports, so comparing against it compared the file with
   * itself and the mismatch warning could never fire.
   */
  const [remoteDuration, setRemoteDuration] = useState(0);
  /**
   * The host video id this viewer chose to sync against even though their
   * file's name did not match it. Names are a heuristic - a film saved as
   * "movie_final.mp4" is still the same film - so a mismatch is a warning
   * with a way through rather than a wall.
   */
  const [forcedMatch, setForcedMatch] = useState<string | null>(null);
  /**
   * This viewer would rather play a copy they already have than receive the
   * host's. Streaming is the default because it needs nothing from them; this
   * is the way out for someone with the file on disk and a slow connection.
   */
  const [ownCopy, setOwnCopy] = useState(false);
  /** The stream's player has run out of received video and is waiting for more. */
  const [streamBuffering, setStreamBuffering] = useState(false);

  const amHostRef = useRef(amHost);
  amHostRef.current = amHost;
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const filesRef = useRef(files);
  filesRef.current = files;
  const activeRef = useRef(active);
  activeRef.current = active;
  const subtitlesRef = useRef(subtitles);
  subtitlesRef.current = subtitles;
  const playbackRef = useRef(playbackState);
  playbackRef.current = playbackState;
  /** Reloads spent recovering the current stream from an interrupted read. */
  const streamRetries = useRef(0);

  // ─── Echo suppression ──────────────────────────────────────────────────────
  // Identical in shape to InPagePlayer: queued per kind, because two changes of
  // the same kind can be in flight at once and a single slot leaks the second.
  const echo = useRef<Map<EchoKind, number[]>>(new Map());
  const expect = useCallback((kind: EchoKind) => {
    const queue = echo.current.get(kind) ?? [];
    queue.push(Date.now() + ECHO_TTL_MS);
    echo.current.set(kind, queue);
  }, []);
  /** Withdraw an expectation whose change never happened (a refused play()). */
  const unexpect = useCallback((kind: EchoKind) => {
    echo.current.get(kind)?.pop();
  }, []);
  const consume = useCallback((kind: EchoKind) => {
    const queue = echo.current.get(kind);
    if (!queue?.length) return false;
    const now = Date.now();
    while (queue.length && queue[0] < now) queue.shift();
    if (!queue.length) return false;
    queue.shift();
    return true;
  }, []);

  const lastCorrection = useRef(0);
  const gestureTimeout = useRef<number | null>(null);
  /** Set while a rate nudge is active, so it can be undone when drift closes. */
  const nudging = useRef(false);
  /** Position and play state to restore once a newly switched rendition loads. */
  const pendingSeed = useRef<{ time: number; play: boolean } | null>(null);

  // ─── Identity against the host ─────────────────────────────────────────────
  const hostId = hostVideo.videoId;
  const hostIsLocal = isLocalVideoId(hostId);
  // The id this player answers to. Normally our own file's, but a viewer who
  // chose "sync anyway" takes the host's, so events stamped with it apply and
  // the rest of the room sees a matching id from us.
  const videoId = active
    ? !amHost && forcedMatch !== null && forcedMatch === hostId
      ? forcedMatch
      : active.videoId
    : null;
  const identityMismatch = !amHost && active !== null && hostIsLocal && hostId !== videoId;
  const hostOnYouTube = !amHost && hostId !== null && !hostIsLocal;
  // What the host's file is called, when a play event has told us. Shown so a
  // viewer knows which of their files to pick - and a host back from a reload,
  // which of theirs the room is still playing.
  const hostTitle =
    (!amHost || !active) && playbackState.platform?.startsWith(LOCAL_PLATFORM_PREFIX)
      ? playbackState.platform.slice(LOCAL_PLATFORM_PREFIX.length)
      : null;
  const platformLabel = active?.title ? `${LOCAL_PLATFORM_PREFIX}${active.title}` : 'Local file';

  // A different file is a different comparison; neither the override nor the
  // other side's length carries over to it.
  useEffect(() => {
    setRemoteDuration(0);
  }, [videoId]);
  useEffect(() => {
    setForcedMatch(null);
  }, [active?.videoId]);

  // ─── Quality options ───────────────────────────────────────────────────────
  // Only the files matching the mounted one's identity are renditions of it;
  // other episodes loaded this session are a different title entirely.
  const qualityOptions = useMemo(() => {
    if (!active) return [];
    return buildQualityOptions(files.filter((f) => f.videoId === active.videoId));
  }, [files, active]);

  // ─── Duration mismatch against the room ────────────────────────────────────
  // The failure this catches is the nastiest one in the whole feature: two rips
  // of the same episode with different intro cards stay in sync for a minute
  // and then drift apart permanently, and nothing on screen would explain why.
  const mismatch = useMemo(() => {
    if (!active || amHost || !active.duration || !remoteDuration) return null;
    const cmp = compareDuration(active.duration, remoteDuration);
    return cmp.mismatched ? cmp : null;
  }, [active, amHost, remoteDuration]);

  // ─── Release blob URLs ─────────────────────────────────────────────────────
  // A 4K file held by an un-revoked object URL pins its whole extent in the
  // browser's blob store; a session that loads a few episodes would otherwise
  // hold all of them until the tab closes. Read through refs: an empty-deps
  // cleanup closes over the *first* render, where `files` is always [], so it
  // used to revoke nothing at all.
  useEffect(() => {
    return () => {
      for (const file of filesRef.current) URL.revokeObjectURL(file.objectUrl);
      for (const sub of subtitlesRef.current) URL.revokeObjectURL(sub.url);
    };
  }, []);

  // ─── Surrender the clock on unmount ────────────────────────────────────────
  useEffect(() => () => setInPageLocal(null, null), [setInPageLocal]);

  // ─── Declare what we hold ──────────────────────────────────────────────────
  useEffect(() => {
    setInPageLocal(videoId, active?.title ?? null);
  }, [videoId, active?.title, setInPageLocal]);

  // ─── Let go of everything the player holds ─────────────────────────────────
  // Says nothing to the room: taking the room off its video is the host's
  // deliberate "Change video", and is done by the caller.
  const resetPlayer = useCallback(() => {
    // Only files on this device own a blob: URL. A stream's URL is not ours to
    // revoke - the transfer behind it outlives the player.
    for (const f of filesRef.current) if (f.file) URL.revokeObjectURL(f.objectUrl);
    for (const s of subtitlesRef.current) URL.revokeObjectURL(s.url);
    filesRef.current = [];
    subtitlesRef.current = [];
    pendingSeed.current = null;
    streamRetries.current = 0;
    setInPageLocal(null, null);
    setFiles([]);
    setSubtitles([]);
    setActiveText(null);
    setActive(null);
    setError(null);
    setMenu(null);
    setStreamBuffering(false);
  }, [setInPageLocal]);

  // ─── Streaming: the host sends ─────────────────────────────────────────────
  // Whoever hosts with a file on this device offers it to the room. Kept up by
  // someone who has since handed the host role on, too - the room is still
  // watching their file, and taking it away would stop the film for everyone.
  // And taken up by anyone holding the room's file while nobody else is
  // sending it: the host who left and came back as a viewer, say. Everyone
  // still mid-stream then carries on from them instead of being stranded.
  const sharedOffer = share.offer;
  useEffect(() => {
    const file = active?.file;
    if (!active || !file) return;
    const snap = fileShare.getSnapshot();
    const alreadySending = snap.outgoing?.offer.streamId === streamIdFor(file);
    const roomIsOnIt = hostIsLocal && active.videoId === hostId;
    const someoneElseSending =
      sharedOffer !== null && !sharedOffer.away && sharedOffer.videoId === active.videoId;
    if (!amHost && !alreadySending && !(roomIsOnIt && !someoneElseSending)) return;
    const meta = (f: LocalMediaFile) => ({
      videoId: f.videoId,
      title: f.title,
      duration: f.duration,
      width: f.width,
      height: f.height,
    });
    // Every other copy of this title that is loaded goes on offer beside it,
    // so each viewer can choose the one their connection can keep up with.
    const others = files
      .filter((f) => f.file && f.videoId === active.videoId && f.objectUrl !== active.objectUrl)
      .map((f) => ({ file: f.file as File, meta: meta(f) }));
    fileShare.seed(file, meta(active), others);
  }, [active, files, amHost, fileShare, hostIsLocal, hostId, sharedOffer]);

  // Closing the player is not the room leaving the film. An offer keeps going
  // out - the room is still watching it, and the File stays readable without
  // this component - until the room moves to something else (RoomContext ends
  // it then). Receiving pauses; what has arrived is kept for reopening.
  useEffect(
    () => () => {
      fileShare.setReceiving(false);
      fileShare.reportStalled(false);
    },
    [fileShare]
  );

  // ─── Streaming: everyone else receives ─────────────────────────────────────
  const activeIsStream = active !== null && !active.file;
  // The offer worth acting on: the one for what the room is watching.
  const offer =
    !amHost &&
    share.offer &&
    (share.offer.from === hostUserId || share.offer.videoId === hostId) &&
    // Mid-transfer from someone else (a host handover): stay with them.
    (!incoming || incoming.offer.from === share.offer.from)
      ? share.offer
      : null;
  // Which of the copies on offer this viewer receives. Their own pick while it
  // is still on offer; failing that, whatever is already arriving (so the host
  // changing what *they* watch does not restart everyone's download); failing
  // that, the host's own.
  const [preferredStream, setPreferredStream] = useState<string | null>(null);
  const streamsOnOffer = useMemo(() => (offer ? offeredStreams(offer) : []), [offer]);
  const arrivingId = incoming?.offer.streamId ?? null;
  const offerStreamId = offer
    ? ((preferredStream && streamsOnOffer.some((x) => x.streamId === preferredStream)
        ? preferredStream
        : arrivingId && streamsOnOffer.some((x) => x.streamId === arrivingId)
          ? arrivingId
          : offer.streamId) ?? null)
    : null;
  const offerTitleId = offer?.videoId ?? null;

  // Ask what is on offer. A host announces when it starts, but that is no use
  // to someone who walked in afterwards.
  // Asked a few times in quick succession first: the room channel may still be
  // connecting when this player opens, and a question sent into that is lost.
  useEffect(() => {
    if (amHost || offerStreamId) return;
    fileShare.query();
    const early = [700, 1800, 3200].map((delay) =>
      window.setTimeout(() => fileShare.query(), delay)
    );
    // Beyond that, only while the room is known to be on a file - otherwise
    // there is nothing to wait for and no reason to keep asking.
    const timer = hostIsLocal ? window.setInterval(() => fileShare.query(), 5000) : null;
    return () => {
      for (const id of early) window.clearTimeout(id);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [amHost, offerStreamId, hostIsLocal, fileShare]);

  // A different file is a fresh choice between streaming it and owning it.
  // Keyed on the title, not the stream: switching between copies of the same
  // film is not a different film.
  const lastOfferId = useRef<string | null>(null);
  useEffect(() => {
    const previous = lastOfferId.current;
    lastOfferId.current = offerTitleId;
    if (previous !== null && offerTitleId !== null && previous !== offerTitleId) {
      setOwnCopy(false);
      setPreferredStream(null);
    }
  }, [offerTitleId]);

  // Start receiving without being asked. The head start is collected from
  // where the room is now, so someone joining an hour in does not sit through
  // the opening credits' worth of download first.
  const wantStream = offerStreamId !== null && !ownCopy && !active?.file;
  useEffect(() => {
    if (!wantStream || !offerStreamId) return;
    const current = fileShare.getSnapshot().offer;
    const clock = playbackRef.current.currentTime;
    const fraction = current && current.duration > 0 ? clock / current.duration : 0;
    fileShare.receive(offerStreamId, fraction);
  }, [wantStream, offerStreamId, fileShare]);

  // Mount the stream once its head start is in, and let go of it the moment
  // the transfer behind it is gone (the host changed video, or stopped).
  const incomingUrl = incoming?.url ?? null;
  const streamPlayable = incoming?.phase === 'ready' || incoming?.phase === 'complete';
  useEffect(() => {
    const current = activeRef.current;
    if (current && !current.file) {
      if (current.objectUrl !== incomingUrl) resetPlayer();
      return;
    }
    if (current || !streamPlayable || ownCopy) return;
    const stream = fileShare.getSnapshot().incoming;
    if (!stream) return;
    const from = stream.offer;
    const file: LocalMediaFile = {
      videoId: from.videoId,
      title: from.title,
      fileName: from.fileName,
      size: from.size,
      duration: from.duration,
      height: from.height,
      width: from.width,
      objectUrl: stream.url,
      readable: true,
    };
    filesRef.current = [file];
    setFiles([file]);
    setActive(file);
    setError(null);
    setPickError(null);
  }, [incomingUrl, streamPlayable, ownCopy, active, fileShare, resetPlayer]);

  /** Give up on the stream in favour of a file already on this device. */
  const playOwnCopy = useCallback(() => {
    setOwnCopy(true);
    fileShare.dropIncoming();
    if (activeRef.current && !activeRef.current.file) resetPlayer();
  }, [fileShare, resetPlayer]);

  // ─── Accept a picked file ──────────────────────────────────────────────────
  const acceptFiles = useCallback(async (picked: FileList | File[] | null) => {
    if (!picked?.length) return;
    setPickError(null);
    setProbing(true);
    try {
      const accepted: LocalMediaFile[] = [];
      for (const file of Array.from(picked)) {
        const reason = unplayableReason(file);
        if (reason) {
          setPickError(reason);
          continue;
        }
        // Attempt every video file, then judge it by what the browser actually
        // did with it. Guessing from the extension used to reject .mkv outright,
        // which threw away files that play perfectly.
        const probed = await probeFile(file);
        if (!probed.readable) {
          URL.revokeObjectURL(probed.objectUrl);
          setPickError(containerAdvice(file.name));
          continue;
        }
        accepted.push(probed);
      }
      if (!accepted.length) return;

      // Replace by videoId+height so re-picking the same file does not stack
      // duplicate renditions in the quality menu. Worked out here rather than
      // inside a state updater, because revoking a URL is a side effect and
      // updaters may run twice.
      const next = [...filesRef.current];
      const discard: string[] = [];
      for (const file of accepted) {
        const at = next.findIndex((f) => f.videoId === file.videoId && f.height === file.height);
        if (at < 0) {
          next.push(file);
        } else if (next[at].objectUrl === activeRef.current?.objectUrl) {
          // The one on screen. Revoking its URL would leave the element reading
          // from a dead blob mid-playback, and it is the same file anyway.
          discard.push(file.objectUrl);
        } else {
          discard.push(next[at].objectUrl);
          next[at] = file;
        }
      }
      filesRef.current = next;
      setFiles(next);
      for (const url of discard) URL.revokeObjectURL(url);

      // Mount the highest-resolution of what just arrived, matching what
      // every player does when handed a choice.
      const best = accepted.reduce((a, b) => (b.height > a.height ? b : a));
      setActive((prev) => (prev && prev.videoId === best.videoId ? prev : best));
      setError(null);
    } finally {
      setProbing(false);
    }
  }, []);

  // ─── Reopening: pick up the file still on offer ────────────────────────────
  // The player was closed (or flipped to the YouTube source and back) while
  // the room kept watching a file from this device. The offer outlived the
  // player, and so did the File, so it is simply opened again - nobody should
  // have to find the same file twice in one sitting.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || active || files.length) return;
    restored.current = true;
    const seeded = fileShare.seededFiles();
    if (!seeded.length) return;
    if (hostId !== null && seeded[0].meta.videoId !== hostId) return;
    void acceptFiles(seeded.map((s) => s.file));
  }, [active, files.length, fileShare, hostId, acceptFiles]);

  // ─── Subtitles ─────────────────────────────────────────────────────────────
  // Browsers expose almost no embedded subtitle streams to the page (Chrome
  // none at all for .mkv/.mp4), so a separate .srt/.vtt is how most people
  // actually get them. Converted to WebVTT and attached as a <track>.
  const acceptSubtitles = useCallback(async (picked: FileList | null) => {
    const file = picked?.[0];
    if (!file) return;
    if (!SUBTITLE_EXTENSIONS.test(file.name)) {
      setPickError('Subtitles need to be an .srt or .vtt file.');
      return;
    }
    try {
      const vtt = subtitlesToVtt(await file.text());
      const url = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
      const id = `sub-${Date.now().toString(36)}`;
      setSubtitles((prev) => [
        ...prev,
        { id, label: file.name.replace(SUBTITLE_EXTENSIONS, ''), url },
      ]);
      setActiveText(id);
      setPickError(null);
    } catch {
      setPickError('That subtitle file could not be read.');
    }
  }, []);

  /** Re-read the element's subtitle tracks into the menu. */
  const refreshTextTracks = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    setTextTracks(
      subtitleTracks(el).map((t, i) => ({
        id: trackId(t, i),
        label: t.label || t.language || `Subtitles ${i + 1}`,
      }))
    );
  }, []);

  // Tracks arrive asynchronously (attached <track>s, late-parsed embedded
  // ones), so listen rather than reading once at metadata time.
  useEffect(() => {
    const el = videoRef.current;
    if (!el?.textTracks) return;
    const list = el.textTracks;
    refreshTextTracks();
    list.addEventListener('addtrack', refreshTextTracks);
    list.addEventListener('removetrack', refreshTextTracks);
    return () => {
      list.removeEventListener('addtrack', refreshTextTracks);
      list.removeEventListener('removetrack', refreshTextTracks);
    };
  }, [active?.objectUrl, refreshTextTracks]);

  // The chosen track is shown and every other one hidden. Re-applied when the
  // element is replaced (a quality switch), which resets every track's mode.
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    subtitleTracks(el).forEach((t, i) => {
      t.mode = trackId(t, i) === activeText ? 'showing' : 'disabled';
    });
  }, [activeText, active?.objectUrl, subtitles, textTracks]);

  // ─── Broadcast deliberate local actions ────────────────────────────────────
  // Each handler checks the event came from the element on screen. A quality
  // switch replaces the element, and the old one fires a parting `pause` as it
  // is removed - read against the *new* element's position, that went out as
  // "pause everyone at 0:00".
  const onPlay = useCallback(
    (e: React.SyntheticEvent<HTMLVideoElement>) => {
      const el = e.currentTarget;
      if (el !== videoRef.current || !videoId) return;
      setNeedsGesture(false);
      if (consume('play')) return;
      broadcastEvent('PLAY', {
        currentTime: el.currentTime,
        platform: platformLabel,
        videoId,
        videoUrl: null,
        duration: knownDuration(el),
      });
    },
    [broadcastEvent, consume, videoId, platformLabel]
  );

  const onPause = useCallback(
    (e: React.SyntheticEvent<HTMLVideoElement>) => {
      const el = e.currentTarget;
      if (el !== videoRef.current || !videoId) return;
      if (consume('pause')) return;
      // A pause fired because playback reached the end is not a user action, and
      // rebroadcasting it drags everyone else to the final frame.
      if (el.ended) return;
      broadcastEvent('PAUSE', {
        currentTime: el.currentTime,
        videoId,
        videoUrl: null,
        duration: knownDuration(el),
      });
    },
    [broadcastEvent, consume, videoId]
  );

  /**
   * Real seek events - no inference needed.
   *
   * Published by viewers too, as play and pause already were: broadcastEvent
   * drops them in a room locked to the host, and otherwise "anyone can seek
   * for everyone" is the room's rule. Gating them on the host here left a
   * viewer's seek to be dragged straight back by the next heartbeat. The
   * corrective seeks the heartbeat itself makes are expected, and consumed.
   */
  const onSeeked = useCallback(
    (e: React.SyntheticEvent<HTMLVideoElement>) => {
      const el = e.currentTarget;
      if (el !== videoRef.current || !videoId) return;
      if (consume('seek')) return;
      broadcastEvent('SEEK', {
        from: el.currentTime,
        to: el.currentTime,
        videoId,
        videoUrl: null,
        duration: knownDuration(el),
      });
    },
    [broadcastEvent, consume, videoId]
  );

  // ─── Metadata → duration, tracks ───────────────────────────────────────────
  const onLoadedMetadata = useCallback(
    (e: React.SyntheticEvent<HTMLVideoElement>) => {
      const el = e.currentTarget;
      if (el !== videoRef.current || !active) return;

      // The probe's numbers can be wrong for odd containers; the mounted element
      // is authoritative, so fold what it reports back into the file record.
      if (Number.isFinite(el.duration) && el.duration > 0 && el.duration !== active.duration) {
        const corrected = {
          ...active,
          duration: el.duration,
          height: el.videoHeight || active.height,
          width: el.videoWidth || active.width,
        };
        setActive(corrected);
        setFiles((prev) => prev.map((f) => (f.objectUrl === corrected.objectUrl ? corrected : f)));
      }

      // A rendition switch: pick up exactly where the previous element was, so
      // the switch is invisible apart from the picture. Expected, so the host
      // does not announce a seek and a play the room never asked for.
      const seed = pendingSeed.current;
      pendingSeed.current = null;
      if (seed) {
        expect('seek');
        el.currentTime = seed.time;
        if (seed.play) {
          expect('play');
          void el.play().catch(() => {
            unexpect('play');
            setNeedsGesture(true);
          });
        }
      }
      el.playbackRate = speedRef.current;

      // Audio and text tracks, where the browser exposes them. Chrome does not
      // implement audioTracks on most builds, so this is best-effort by design -
      // the menu entry simply does not appear when there is nothing to list.
      const audio = (
        el as HTMLVideoElement & {
          audioTracks?: ArrayLike<{
            id: string;
            label: string;
            language: string;
            enabled: boolean;
          }>;
        }
      ).audioTracks;
      if (audio && audio.length > 1) {
        setAudioTracks(
          Array.from(audio).map((t, i) => ({
            id: t.id || String(i),
            label: t.label || t.language || `Track ${i + 1}`,
          }))
        );
        const on = Array.from(audio).findIndex((t) => t.enabled);
        setActiveAudio(on >= 0 ? Array.from(audio)[on].id || String(on) : null);
      } else {
        setAudioTracks([]);
      }

      refreshTextTracks();
    },
    [active, expect, unexpect, refreshTextTracks]
  );

  // ─── Live position sampler for the host heartbeat ──────────────────────────
  useEffect(() => {
    if (!active) return;
    return registerPositionSampler(() => {
      const el = videoRef.current;
      if (!el) return null;
      return { currentTime: el.currentTime, playing: !el.paused && !el.ended };
    });
  }, [active, registerPositionSampler]);

  // ─── Local position reporting ──────────────────────────────────────────────
  useEffect(() => {
    if (!active) return;
    const interval = setInterval(() => {
      const el = videoRef.current;
      if (!el) return;
      reportInPagePosition(el.currentTime, !el.paused && !el.ended, knownDuration(el));
    }, TICK_MS);
    return () => clearInterval(interval);
  }, [active, reportInPagePosition]);

  // ─── Apply remote events ───────────────────────────────────────────────────
  useEffect(() => {
    if (!active || !videoId) return;

    const unsubscribe = subscribeRemoteSync((event, payload) => {
      const el = videoRef.current;
      if (!el) return;

      // Ignore anything stamped against a different video. Local ids are
      // title-derived, so two people with different rips of the same episode
      // still match here - which is the point; their length difference is
      // surfaced as a warning rather than a refusal to sync.
      const remoteVid = typeof payload.videoId === 'string' ? payload.videoId : null;
      if (remoteVid && remoteVid !== videoId) return;

      const at = typeof payload.currentTime === 'number' ? payload.currentTime : null;
      if (typeof payload.duration === 'number' && payload.duration > 0) {
        setRemoteDuration(payload.duration);
      }

      /** Rate the element should run at when no nudge is in progress. */
      const baseRate = () => speedRef.current;
      const endNudge = () => {
        if (!nudging.current) return;
        nudging.current = false;
        el.playbackRate = baseRate();
      };

      const playAndVerify = () => {
        // Already playing: nothing will change, so nothing to expect. An
        // expectation registered for a change that never happens lingers for
        // its whole TTL and swallows the user's own next press.
        if (!el.paused) return;
        expect('play');
        const attempt = el.play();
        if (attempt) {
          attempt.catch(() => {
            // Autoplay refused - the browser wants a gesture first. Common on
            // phones and on desktop when the tab has never been interacted with.
            unexpect('play');
            setNeedsGesture(true);
          });
        }
        if (gestureTimeout.current !== null) window.clearTimeout(gestureTimeout.current);
        gestureTimeout.current = window.setTimeout(() => {
          gestureTimeout.current = null;
          if (videoRef.current?.paused) setNeedsGesture(true);
        }, 1500);
      };

      const pauseQuietly = () => {
        if (el.paused) return;
        expect('pause');
        el.pause();
      };

      switch (event) {
        case 'PLAY': {
          if (at !== null && Math.abs(el.currentTime - at) > CORRECT_THRESHOLD) {
            expect('seek');
            el.currentTime = at;
          }
          playAndVerify();
          break;
        }
        case 'PAUSE': {
          pauseQuietly();
          endNudge();
          if (at !== null && Math.abs(el.currentTime - at) > 0.1) {
            expect('seek');
            el.currentTime = at;
          }
          break;
        }
        case 'SEEK': {
          const to = typeof payload.to === 'number' ? payload.to : null;
          if (to === null) break;
          expect('seek');
          el.currentTime = to;
          break;
        }
        case 'PLAYBACK_SPEED': {
          // Same key the extension and RoomContext use. Without applying it, a
          // host at 1.5x had every viewer playing at 1x and being hard-seeked
          // forward every few seconds for the rest of the episode.
          const rate = typeof payload.rate === 'number' ? payload.rate : null;
          if (rate === null || rate <= 0) break;
          // Ref first: the ratechange this causes compares against it, and a
          // match is what keeps it from being rebroadcast as our own change.
          speedRef.current = rate;
          setSpeed(rate);
          nudging.current = false;
          el.playbackRate = rate;
          break;
        }
        case 'POSITION_UPDATE': {
          if (at === null) break;
          const hostPlaying = Boolean(payload.playing);

          if (hostPlaying) playAndVerify();
          else pauseQuietly();

          const drift = el.currentTime - at;
          const size = Math.abs(drift);
          const now = Date.now();

          // Paused, a nudge does nothing, so any real gap is a seek. Playing,
          // only a gap too big to nudge away in reasonable time is.
          if (size > HARD_SEEK_THRESHOLD || (el.paused && size > CORRECT_THRESHOLD)) {
            if (now - lastCorrection.current > CORRECT_COOLDOWN_MS) {
              lastCorrection.current = now;
              expect('seek');
              el.currentTime = at;
              endNudge();
            }
          } else if (
            !el.paused &&
            (size > CORRECT_THRESHOLD || (nudging.current && size > SETTLE_THRESHOLD))
          ) {
            // Close the gap by running slightly fast or slow. Unlike the
            // YouTube embed, playbackRate here is a real continuum, so this is
            // imperceptible where a seek would be a visible jump.
            const correction = drift > 0 ? -MAX_NUDGE : MAX_NUDGE;
            nudging.current = true;
            el.playbackRate = baseRate() * (1 + correction);
          } else {
            endNudge();
          }
          break;
        }
        default:
          break;
      }
    });

    return unsubscribe;
  }, [active, videoId, subscribeRemoteSync, expect, unexpect]);

  // ─── Follow the host's choice of file ──────────────────────────────────────
  // Nobody can be handed the room's file, so this can only ever prompt - a
  // viewer, or a host whose reload let go of theirs while the room played on.
  const needsFile = !active && hostIsLocal;

  // ─── Cleanup timers ────────────────────────────────────────────────────────
  useEffect(() => {
    return () => {
      if (gestureTimeout.current !== null) window.clearTimeout(gestureTimeout.current);
    };
  }, []);

  // ─── Apply speed ───────────────────────────────────────────────────────────
  const applySpeed = useCallback(
    (next: number) => {
      speedRef.current = next;
      setSpeed(next);
      const el = videoRef.current;
      if (el) {
        nudging.current = false;
        el.playbackRate = next;
      }
      // `rate` is the key RoomContext and the extension read; anything else is
      // silently dropped and the room's speed never moves.
      if (amHostRef.current) broadcastEvent('PLAYBACK_SPEED', { rate: next, videoId });
    },
    [broadcastEvent, videoId]
  );

  // ─── Switch rendition, keeping position ────────────────────────────────────
  // The whole point of a quality switch is that it is invisible apart from the
  // picture, so the new element is seeded with the old one's position and
  // play state rather than restarting the episode. The seed is applied from
  // the new element's own loadedmetadata, which cannot be missed the way a
  // listener attached a frame later could be for a fast-opening file.
  const switchQuality = useCallback((file: LocalMediaFile) => {
    const el = videoRef.current;
    if (file.objectUrl === activeRef.current?.objectUrl) {
      setMenu(null);
      return;
    }
    pendingSeed.current = { time: el?.currentTime ?? 0, play: el ? !el.paused : false };
    setActive(file);
    setMenu(null);
  }, []);

  // ─── Subtitles on/off from the bar ─────────────────────────────────────────
  // Off remembers what was on, so the button is a real toggle. With nothing
  // to show yet, it is the way to load a file.
  const lastText = useRef<string | null>(null);
  const captionsOn = textTracks.some((t) => t.id === activeText);
  const toggleCaptions = useCallback(() => {
    if (!textTracks.length) {
      subtitleInputRef.current?.click();
      return;
    }
    setActiveText((current) => {
      if (current && textTracks.some((t) => t.id === current)) {
        lastText.current = current;
        return null;
      }
      const again = lastText.current;
      return again && textTracks.some((t) => t.id === again) ? again : textTracks[0].id;
    });
  }, [textTracks]);

  /**
   * The gear opens the menu at its root; "1080p" and "1×" on the bar open it
   * straight at their own page. Pressing the same one again closes it.
   */
  const openMenu = useCallback((page?: ChromeMenuPage) => {
    const target: MenuPage = page ?? 'root';
    setMenu((open) => (open === target || (open && !page) ? null : target));
  }, []);

  const closeMenu = useCallback(() => setMenu(null), []);

  const pickLabel = files.length ? 'Add another file' : 'Choose a video file';

  // ─── Render: picker ────────────────────────────────────────────────────────

  /**
   * One file input, shared by every button that opens the picker.
   *
   * Rendered in both branches rather than once above them: the picker branch
   * returns early, and two elements sharing `fileInputRef` would leave the ref
   * pointing at whichever mounted last - so the picker's own button would open
   * nothing.
   */
  const filePicker = (
    <input
      ref={fileInputRef}
      type="file"
      accept="video/*,.mp4,.m4v,.webm,.mov,.mkv,.avi,.ts,.m2ts"
      multiple
      className="sr-only"
      tabIndex={-1}
      aria-hidden
      onChange={(e) => {
        void acceptFiles(e.target.files);
        e.target.value = ''; // let the same file be picked again
      }}
    />
  );

  const pickErrorLine = pickError && (
    <p
      role="alert"
      className="flex items-start gap-1.5 mt-2 text-[11px] leading-snug text-[var(--status-error)]"
    >
      <AlertCircle size={12} className="shrink-0 mt-0.5" />
      <span className="break-words min-w-0">{pickError}</span>
    </p>
  );

  /** Take the room off this file for everyone. Host only. */
  const removeVideo = useCallback(() => {
    fileShare.stopSeeding();
    // In the same batch as the player letting go, so the room is off the file
    // before anything could re-declare it.
    if (amHostRef.current) clearRoomVideo();
    resetPlayer();
  }, [fileShare, clearRoomVideo, resetPlayer]);

  const selectAudio = useCallback((id: string) => {
    const el = videoRef.current as
      (HTMLVideoElement & { audioTracks?: ArrayLike<{ id: string; enabled: boolean }> }) | null;
    const list = el?.audioTracks;
    if (!list) return;
    Array.from(list).forEach((t, i) => {
      t.enabled = (t.id || String(i)) === id;
    });
    setActiveAudio(id);
  }, []);

  if (!active && incoming && !ownCopy) {
    return <ReceivePanel incoming={incoming} onOwnCopy={playOwnCopy} />;
  }

  if (!active) {
    // The host flipped this player to files while the room is on a YouTube
    // video. Nothing has changed for anyone yet; say so, and what will.
    const roomOnYouTube = amHost && hostId !== null && !hostIsLocal;
    return (
      <div className="relative px-4 sm:px-5 pt-2">
        {filePicker}
        <div className="rounded-xl border border-border bg-card p-4">
          {roomOnYouTube && (
            <div className="mb-3 px-3 py-2 rounded-lg border border-[var(--status-warning)]/40 bg-[var(--status-warning)]/5">
              <p className="text-[11px] leading-snug text-muted-foreground">
                <span className="font-semibold text-foreground">
                  The room is still playing a YouTube video.
                </span>{' '}
                Picking a file here replaces it for everyone.
              </p>
              <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
                {onUseYouTube && (
                  <button
                    type="button"
                    onClick={onUseYouTube}
                    className="text-[11px] font-semibold text-primary hover:underline underline-offset-2"
                  >
                    Back to YouTube
                  </button>
                )}
                <button
                  type="button"
                  onClick={clearRoomVideo}
                  className="text-[11px] text-muted-foreground hover:text-foreground transition-colors"
                >
                  Stop it for everyone
                </button>
              </div>
            </div>
          )}

          <p className="text-xs text-muted-foreground mb-3">
            {needsFile
              ? amHost
                ? `The room is still playing ${hostTitle ? `"${hostTitle}"` : 'your file'}. Pick it again to pick up where everyone is - nothing is downloaded, your file stays on this device.`
                : offer
                  ? offer.away
                    ? `${offer.fromName || 'The host'} left while streaming ${hostTitle ? `"${hostTitle}"` : 'a file'}. It carries on as soon as they're back - or pick your own copy to watch right away.`
                    : `The host is streaming ${hostTitle ? `"${hostTitle}"` : 'a file'} to the room. Pick your own copy of it to play that instead - useful on a slow connection.`
                  : `The host is playing ${hostTitle ? `"${hostTitle}"` : 'a file'} from their device. It starts streaming to you as soon as their player is open - or pick your own copy to watch right away.`
              : hostOnYouTube
                ? 'The host is playing a YouTube video. Switch to the YouTube player to watch along, or pick a file of your own here.'
                : amHost
                  ? 'Pick a video file from this device. It streams straight from your browser to everyone in the room as you watch - nobody else needs the file, and nothing is uploaded to a server.'
                  : 'Pick a video file from this device to play here. When the host picks one, it streams to you automatically.'}
          </p>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={probing}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90 transition-opacity disabled:opacity-60"
          >
            <FileVideo size={15} />
            {probing ? 'Reading file…' : pickLabel}
          </button>

          {pickErrorLine}

          {offer && ownCopy && (
            <button
              type="button"
              onClick={() => setOwnCopy(false)}
              className="mt-3 w-full text-center text-xs font-semibold text-primary hover:underline"
            >
              Stream it from the host instead
            </button>
          )}

          {onUseYouTube && (hostOnYouTube || (amHost && !roomOnYouTube && !needsFile)) && (
            <p className="mt-3 text-[11px] text-muted-foreground">
              {hostOnYouTube ? 'Or ' : 'Or '}
              <button
                type="button"
                onClick={onUseYouTube}
                className="font-semibold text-foreground hover:text-primary transition-colors underline underline-offset-2 decoration-border"
              >
                {hostOnYouTube
                  ? 'watch the YouTube video with them'
                  : 'paste a YouTube link instead'}
              </button>
            </p>
          )}

          <p className="mt-3 text-[10px] leading-snug text-muted-foreground">
            Plays at the file&rsquo;s full original quality - 4K included. Most files work, .mkv and
            .mp4 alike; if yours can&rsquo;t be opened you&rsquo;ll get the one-line fix.
          </p>
        </div>
      </div>
    );
  }

  // ─── Render: player ────────────────────────────────────────────────────────

  const resolution = active.height ? qualityLabel(active.height) : null;
  const rate = bitrateMbps(active.size, active.duration);

  // ─── What the Quality page offers, and to whom ─────────────────────────────
  // On a stream it is the copies the host has put on offer; on a file from
  // this device, the copies loaded here. Either way the list is real: every
  // entry is a different file, never the same one scaled down.
  const qualityChoices: QualityChoice[] = activeIsStream
    ? [...streamsOnOffer]
        .sort((a, b) => b.height - a.height || b.size - a.size)
        .map((option) => {
          const mbps = bitrateMbps(option.size, option.duration);
          return {
            id: option.streamId,
            label: option.height ? qualityLabel(option.height) : 'Original',
            hint: [mbps > 0 ? `${mbps.toFixed(1)} Mbps` : '', formatSize(option.size)]
              .filter(Boolean)
              .join(' · '),
            selected: option.streamId === arrivingId,
            onPick: () => {
              setMenu(null);
              if (option.streamId !== arrivingId) setPreferredStream(option.streamId);
            },
          };
        })
    : qualityOptions.map((option) => ({
        id: option.file.objectUrl,
        label: option.label,
        hint: [
          option.bitrateMbps > 0 ? `${option.bitrateMbps.toFixed(1)} Mbps` : '',
          formatSize(option.file.size),
        ]
          .filter(Boolean)
          .join(' · '),
        selected: option.file.objectUrl === active.objectUrl,
        onPick: () => switchQuality(option.file),
      }));
  const qualityNote = activeIsStream
    ? qualityChoices.length > 1
      ? 'Each is a separate copy the host has loaded. A smaller one starts sooner and keeps up on a slow connection.'
      : 'The host is sending one quality. When they add another copy of this video, it appears here for you to choose.'
    : qualityChoices.length > 1
      ? amHost
        ? 'Everyone in the room can pick any of these for themselves.'
        : 'These are the copies loaded on this device.'
      : amHost
        ? 'Nothing is re-encoded, so a quality is a file. Add a smaller copy of this video and everyone in the room can choose it.'
        : 'Add another copy of this video at a different resolution to switch between them.';

  // ─── The stream, in words ──────────────────────────────────────────────────
  const hostName = incoming?.offer.fromName || 'The host';
  const hostAway = activeIsStream && incoming?.host === 'away' && incoming.phase !== 'complete';
  // Roughly how long the run of video already here lasts, from the file's
  // average bitrate. Enough to say "you have a few minutes", which is the
  // only thing a viewer of a vanished host wants to know.
  const bufferedSeconds =
    incoming && active.duration > 0 && active.size > 0
      ? Math.floor(incoming.ahead / (active.size / active.duration))
      : 0;
  const bufferedText =
    bufferedSeconds >= 60
      ? `${Math.floor(bufferedSeconds / 60)} min`
      : bufferedSeconds > 0
        ? `${bufferedSeconds}s`
        : '';
  const barStatus: string | undefined =
    activeIsStream && incoming && incoming.phase !== 'complete'
      ? hostAway
        ? `${hostName} disconnected${bufferedText ? ` · ${bufferedText} left` : ''}`
        : streamBuffering
          ? incoming.connected || incoming.peers > 0
            ? `Buffering${formatRate(incoming.rate) ? ` · ${formatRate(incoming.rate)}` : ''}`
            : 'Reconnecting to the host…'
          : undefined
      : undefined;

  return (
    // `relative` is load-bearing: the hidden file inputs at the bottom are
    // position:absolute (sr-only), and without a positioned ancestor they were
    // placed against the page itself - below the player, past the bottom of the
    // viewport, outside every overflow clip on the way up. That made the whole
    // document scrollable, and picking a file scrolled the room off screen.
    <div className="relative px-4 sm:px-5 pt-2 shrink-0">
      <div className="player-card">
        <PlayerHeader
          icon={<FileVideo size={17} />}
          title={active.title || active.fileName}
          titleText={active.fileName}
          duration={active.duration}
          choices={audioTracks.length > 1 ? audioTracks : undefined}
          activeChoice={activeAudio}
          onChoice={selectAudio}
          choicesLabel="Audio language"
          extra={
            activeIsStream && incoming ? (
              <span
                className={`hidden sm:inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  hostAway
                    ? 'bg-[var(--status-warning)]/10 text-[var(--status-warning)]'
                    : 'bg-muted text-muted-foreground'
                }`}
              >
                <span
                  aria-hidden
                  className={`h-1.5 w-1.5 rounded-full ${
                    hostAway
                      ? 'bg-[var(--status-warning)]'
                      : incoming.connected
                        ? 'bg-primary'
                        : 'bg-muted-foreground'
                  }`}
                />
                {hostAway ? 'Host away' : 'Streaming'}
                {incoming.peers > 0 &&
                  ` · ${incoming.peers + (incoming.connected ? 1 : 0)} sources`}
              </span>
            ) : resolution ? (
              <span className="hidden sm:inline-flex shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                {resolution}
              </span>
            ) : null
          }
          onClose={amHost ? removeVideo : activeIsStream ? undefined : resetPlayer}
          closeLabel={amHost ? 'Remove video for everyone' : 'Close this file'}
        />

        <div ref={wrapRef} data-player-shell className="relative flex flex-col bg-black">
          <PlayerChrome
            videoRef={videoRef}
            wrapRef={wrapRef}
            sourceKey={active.objectUrl}
            suspended={Boolean(error) || needsGesture}
            arrivalMap={activeIsStream && incoming ? incoming.map : null}
            starved={activeIsStream && streamBuffering}
            speed={speed}
            onSpeed={applySpeed}
            captionsOn={captionsOn}
            hasCaptions={textTracks.length > 0}
            onToggleCaptions={toggleCaptions}
            qualityText={(qualityChoices.find((q) => q.selected)?.label ?? resolution) || null}
            menuOpen={menu !== null}
            onOpenMenu={openMenu}
            gearRef={gearRef}
            controlsRef={controlsRef}
            status={barStatus}
            menu={
              menu && (
                <SettingsMenu
                  page={menu}
                  setPage={setMenu}
                  onClose={closeMenu}
                  anchorRef={gearRef}
                  controlsRef={controlsRef}
                  file={active}
                  resolution={resolution}
                  bitrate={rate}
                  qualityChoices={qualityChoices}
                  qualityNote={qualityNote}
                  onAddQuality={
                    activeIsStream
                      ? undefined
                      : () => {
                          setMenu(null);
                          fileInputRef.current?.click();
                        }
                  }
                  speed={speed}
                  onSpeed={applySpeed}
                  audioTracks={audioTracks}
                  activeAudio={activeAudio}
                  onAudio={selectAudio}
                  textTracks={textTracks}
                  activeText={activeText}
                  onText={(id) => setActiveText(id)}
                  onLoadSubtitles={() => {
                    setMenu(null);
                    subtitleInputRef.current?.click();
                  }}
                  compact={compactMenu}
                  portalTarget={wrapRef}
                />
              )
            }
          >
            <video
              ref={videoRef}
              key={active.objectUrl}
              src={active.objectUrl}
              // No `controls`: PlayerChrome draws them, the same in every browser.
              // (An iPhone still gets the system's own once it is full screen -
              // that is the only full screen an iPhone has.)
              playsInline
              preload="metadata"
              className="absolute inset-0 w-full h-full bg-black"
              onPlay={onPlay}
              onPause={onPause}
              onSeeked={onSeeked}
              onLoadedMetadata={onLoadedMetadata}
              onRateChange={(e) => {
                // A rate the user set through the native menu should stick and be
                // broadcast; one we set (drift nudge, a remote speed change) should
                // not. `nudging` and the speed ref are what tell them apart.
                const el = e.currentTarget;
                if (el !== videoRef.current || nudging.current) return;
                if (Math.abs(el.playbackRate - speedRef.current) > 0.01)
                  applySpeed(el.playbackRate);
              }}
              onWaiting={(e) => {
                if (e.currentTarget !== videoRef.current || !activeIsStream) return;
                setStreamBuffering(true);
                fileShare.reportStalled(true);
              }}
              onPlaying={(e) => {
                if (e.currentTarget !== videoRef.current) return;
                streamRetries.current = 0;
                setStreamBuffering(false);
                fileShare.reportStalled(false);
              }}
              onCanPlay={(e) => {
                if (e.currentTarget !== videoRef.current) return;
                setStreamBuffering(false);
                fileShare.reportStalled(false);
              }}
              onError={(e) => {
                const el = e.currentTarget;
                if (el !== videoRef.current) return;
                const code = el.error?.code;
                // A stream read can be cut short without anything being wrong with
                // the file - the browser restarted the worker serving it, say. The
                // bytes are still here, so the element is simply pointed at them
                // again, a few times, before this is called a failure.
                if (
                  activeIsStream &&
                  (code === MediaError.MEDIA_ERR_NETWORK ||
                    code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) &&
                  streamRetries.current < 3
                ) {
                  streamRetries.current += 1;
                  pendingSeed.current = {
                    time: el.currentTime || playbackRef.current.currentTime,
                    play: playbackRef.current.playing,
                  };
                  window.setTimeout(() => {
                    if (videoRef.current === el) el.load();
                  }, 600 * streamRetries.current);
                  return;
                }
                setError(
                  activeIsStream
                    ? code === MediaError.MEDIA_ERR_NETWORK
                      ? 'The stream from the host was interrupted and could not be picked up again. Reload the page to restart it, or play your own copy of the file.'
                      : `This browser cannot play the file the host is streaming (${active.fileName}). It most likely uses a codec this device has no support for, such as HEVC/H.265. Try another browser, or ask the host to convert it to H.264.`
                    : describeMediaError(el, active.fileName)
                );
              }}
            >
              {subtitles.map((sub) => (
                <track key={sub.id} id={sub.id} kind="subtitles" src={sub.url} label={sub.label} />
              ))}
            </video>

            {error && (
              <div
                role="alert"
                className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 p-4 sm:p-6 text-center bg-card overflow-y-auto"
              >
                <AlertCircle size={20} className="text-[var(--status-error)] shrink-0" />
                <p className="text-[11px] sm:text-xs text-muted-foreground max-w-md break-words select-text">
                  {error}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    if (activeIsStream) {
                      playOwnCopy();
                      return;
                    }
                    setError(null);
                    fileInputRef.current?.click();
                  }}
                  className="mt-1 text-xs text-primary underline"
                >
                  {activeIsStream ? 'Play my own copy instead' : 'Pick a different file'}
                </button>
              </div>
            )}

            {needsGesture && !error && (
              <button
                type="button"
                onClick={() => {
                  setNeedsGesture(false);
                  const el = videoRef.current;
                  if (!el?.paused) return;
                  expect('play');
                  void el.play().catch(() => {
                    unexpect('play');
                    setNeedsGesture(true);
                  });
                }}
                className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-black/70 backdrop-blur-sm"
              >
                <Play size={28} className="text-primary" />
                <span className="text-xs font-semibold">Tap to join playback</span>
                <span className="text-[10px] text-muted-foreground px-6 text-center">
                  Your browser needs a tap before it will start the video
                </span>
              </button>
            )}

            {/* The host is gone and the picture has caught up with what they
                sent. Said plainly, with what is being done about it, because
                a spinner that never stops reads as "broken". */}
            {hostAway && streamBuffering && !error && !needsGesture && incoming && (
              <div
                role="status"
                className="absolute inset-0 z-20 flex items-center justify-center p-4 bg-black/60 backdrop-blur-[2px]"
              >
                <div className="max-w-sm rounded-xl border border-white/10 bg-[#0e1526]/95 px-4 py-3.5 text-center shadow-xl">
                  <p className="text-sm font-semibold text-white">
                    Waiting for {hostName} to come back
                  </p>
                  <p className="mt-1 text-[11px] leading-snug text-white/70">
                    Everything that already arrived is kept, and the film carries on from here the
                    moment they&rsquo;re back.
                    {incoming.peers > 0
                      ? ` Meanwhile ${incoming.peers === 1 ? 'another viewer is' : `${incoming.peers} other viewers are`} filling in what they have.`
                      : ''}
                  </p>
                  <button
                    type="button"
                    onClick={playOwnCopy}
                    className="mt-2.5 text-xs font-semibold text-primary hover:underline underline-offset-2"
                  >
                    Play my own copy instead
                  </button>
                </div>
              </div>
            )}
          </PlayerChrome>
        </div>
      </div>

      {/* Not the same title as the host's - every event is being ignored. Said
          out loud, because silently refusing to sync looks exactly like a
          broken app. */}
      {hostOnYouTube && (
        <div
          role="status"
          className="mt-2 px-3 py-2 rounded-lg border border-[var(--status-warning)]/40 bg-[var(--status-warning)]/5 flex flex-wrap items-center gap-x-3 gap-y-1.5"
        >
          <p className="flex-1 min-w-[12rem] text-[11px] leading-snug text-muted-foreground">
            <span className="font-semibold text-foreground">
              The host is playing a YouTube video, not a file.
            </span>{' '}
            Switch to the YouTube player to watch along with them.
          </p>
          {onUseYouTube && (
            <button
              type="button"
              onClick={onUseYouTube}
              className="shrink-0 text-xs font-semibold text-primary hover:underline"
            >
              Watch with them
            </button>
          )}
        </div>
      )}

      {identityMismatch && (
        <div
          role="status"
          className="mt-2 px-3 py-2 rounded-lg border border-[var(--status-warning)]/40 bg-[var(--status-warning)]/5 flex flex-wrap items-center gap-x-3 gap-y-1.5"
        >
          <p className="flex-1 min-w-[12rem] text-[11px] leading-snug text-muted-foreground">
            <span className="font-semibold text-foreground">
              This doesn&rsquo;t look like the host&rsquo;s video
              {hostTitle ? ` ("${hostTitle}")` : ''}.
            </span>{' '}
            Sync is paused for you. If it is the same video under a different name, sync anyway.
          </p>
          <button
            type="button"
            onClick={() => setForcedMatch(hostId)}
            className="shrink-0 text-xs font-semibold text-primary hover:underline"
          >
            Sync anyway
          </button>
        </div>
      )}

      {/* Duration mismatch - the failure mode worth interrupting for. */}
      {mismatch && !identityMismatch && (
        <div
          role="status"
          className="mt-2 px-3 py-2 rounded-lg border border-[var(--status-warning)]/40 bg-[var(--status-warning)]/5"
        >
          <p className="text-[11px] leading-snug text-muted-foreground">
            <span className="font-semibold text-foreground">
              Your file is {Math.round(mismatch.deltaSeconds)}s
              {active.duration > remoteDuration ? ' longer' : ' shorter'} than the one playing for
              the room.
            </span>{' '}
            It is probably a different release - playback will drift apart as you watch. Use the
            same copy of the episode to stay in sync.
          </p>
        </div>
      )}

      {/* Room actions. The host can put a YouTube link on instead - the file
          keeps playing for the room until it is loaded - or take the video
          off altogether. */}
      {amHost ? (
        <SourceActions
          hint={
            !playbackState.playing && !error ? (
              <span className="text-primary">Press play to start it for everyone</span>
            ) : null
          }
          switchLabel="Play a YouTube link instead"
          onSwitch={() => onUseYouTube?.()}
          onRemove={removeVideo}
        />
      ) : (
        <div className="flex items-center justify-end gap-3 mt-2">
          <button
            type="button"
            onClick={() => {
              if (activeIsStream) {
                playOwnCopy();
                return;
              }
              resetPlayer();
            }}
            className="text-xs text-muted-foreground hover:text-foreground transition-colors"
          >
            {activeIsStream ? 'Play my own copy' : 'Change file'}
          </button>
        </div>
      )}

      {activeIsStream && incoming && (
        <StreamReadout
          incoming={incoming}
          playhead={
            (active.duration || playbackState.duration) > 0
              ? playbackState.currentTime / (active.duration || playbackState.duration)
              : null
          }
        />
      )}

      {outgoing && active.file && (
        <ShareStrip outgoing={outgoing} playing={playbackState.playing} />
      )}

      {pickErrorLine}

      {filePicker}
      <input
        ref={subtitleInputRef}
        type="file"
        accept=".srt,.vtt"
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          void acceptSubtitles(e.target.files);
          e.target.value = '';
        }}
      />
    </div>
  );
}

// ─── Settings menu ───────────────────────────────────────────────────────────

interface SettingsMenuProps {
  page: MenuPage;
  setPage: (page: MenuPage) => void;
  onClose: () => void;
  /** The gear. Clicks on it are its own toggle, not an "outside" click. */
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  /** The control bar. Its quality and speed buttons open pages of this menu. */
  controlsRef: React.RefObject<HTMLDivElement | null>;
  file: LocalMediaFile;
  resolution: string | null;
  bitrate: number;
  qualityChoices: QualityChoice[];
  /** One or two lines under the list saying where these qualities come from. */
  qualityNote: string;
  /** Load another copy. Absent on a stream, where the copies are the host's. */
  onAddQuality?: () => void;
  speed: number;
  onSpeed: (speed: number) => void;
  audioTracks: { id: string; label: string }[];
  activeAudio: string | null;
  onAudio: (id: string) => void;
  textTracks: { id: string; label: string }[];
  activeText: string | null;
  /** null turns subtitles off. */
  onText: (id: string | null) => void;
  onLoadSubtitles: () => void;
  /** Render as a bottom sheet instead of an anchored popover (phones). */
  compact: boolean;
  /** The player box, which is what is in fullscreen when anything is. */
  portalTarget: React.RefObject<HTMLDivElement | null>;
}

/**
 * The YouTube-style gear menu, minus the parts a local file cannot honestly
 * offer.
 *
 * Quality only appears when more than one file for this title is loaded,
 * because that is the only circumstance in which a resolution choice exists -
 * a single file has exactly one, and a downscale would cost CPU to produce a
 * worse picture at the same (zero) bandwidth.
 */
function SettingsMenu({
  page,
  setPage,
  onClose,
  anchorRef,
  controlsRef,
  file,
  resolution,
  bitrate,
  qualityChoices,
  qualityNote,
  onAddQuality,
  speed,
  onSpeed,
  audioTracks,
  activeAudio,
  onAudio,
  textTracks,
  activeText,
  onText,
  onLoadSubtitles,
  compact,
  portalTarget,
}: SettingsMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  // The portal needs a document, which the server pass does not have.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // Dismiss on outside click and on Escape, the two gestures every menu owes.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      // The sheet has its own scrim handling this; letting both fire would
      // close and immediately reopen when the gear itself is the target.
      if (compact) return;
      const target = e.target as Node;
      // The gear toggles on click. Closing here on its mousedown as well made
      // the click that followed reopen the menu, so it could never be shut
      // from the button that opened it.
      if (
        ref.current?.contains(target) ||
        anchorRef.current?.contains(target) ||
        controlsRef.current?.contains(target)
      ) {
        return;
      }
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        anchorRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose, compact, anchorRef, controlsRef]);

  // Keyboard users land inside the menu, and on the first item of each page as
  // they move through it, instead of tabbing blind past the player to find it.
  useEffect(() => {
    if (!mounted) return;
    const first = ref.current?.querySelector<HTMLElement>(
      '[role="menuitem"], [role="menuitemradio"]'
    );
    first?.focus({ preventScroll: true });
  }, [page, mounted]);

  // Up/Down between items, the way a menu is expected to move.
  const onMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = Array.from(
      ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]') ?? []
    );
    if (!items.length) return;
    e.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const step = e.key === 'ArrowDown' ? 1 : -1;
    items[(at + step + items.length) % items.length]?.focus();
  };

  const activeQuality = qualityChoices.find((q) => q.selected);

  const body = (
    <div
      ref={ref}
      role="menu"
      aria-label="Playback settings"
      onKeyDown={onMenuKeyDown}
      className={
        compact
          ? // Bottom sheet. The player box is `overflow-hidden` for its rounded
            // corners, and a 16:9 box on a 320px screen is only ~180px tall -
            // less than this menu needs - so anchoring inside it cut Fullscreen
            // and the file readout off entirely. Fixed to the viewport instead,
            // which is also the control surface a phone expects.
            'player-menu fixed inset-x-0 bottom-0 z-50 max-h-[70vh] overflow-y-auto scrollbar-thin rounded-t-2xl border-t text-sm pb-[env(safe-area-inset-bottom)]'
          : // Sits on the picture just above the docked bar, under the gear
            // that opened it, and is capped to the picture's own height: the
            // list scrolls rather than being cut off. In full screen the bar
            // floats over the picture, so the menu rises clear of it.
            'player-menu absolute bottom-2.5 right-2.5 z-30 w-[min(17rem,calc(100%-1.25rem))] max-h-[calc(100%-1.25rem)] group-data-[fs]/stage:bottom-[5.5rem] group-data-[fs]/stage:max-h-[calc(100%-6.5rem)] overflow-y-auto scrollbar-thin rounded-xl border text-sm'
      }
    >
      {page === 'root' && (
        <div className="py-1.5">
          <Row
            icon={<Layers size={14} />}
            label="Quality"
            value={activeQuality?.label ?? resolution ?? 'Original'}
            onClick={() => setPage('quality')}
          />
          <Row
            icon={<Gauge size={14} />}
            label="Speed"
            value={speed === 1 ? 'Normal' : `${speed}×`}
            onClick={() => setPage('speed')}
          />
          {audioTracks.length > 1 && (
            <Row
              icon={<AudioLines size={14} />}
              label="Audio"
              value={audioTracks.find((t) => t.id === activeAudio)?.label ?? 'Default'}
              onClick={() => setPage('audio')}
            />
          )}
          <Row
            icon={<Captions size={14} />}
            label="Subtitles"
            value={
              textTracks.length > 0
                ? (textTracks.find((t) => t.id === activeText)?.label ?? 'Off')
                : 'Add a file'
            }
            onClick={textTracks.length > 0 ? () => setPage('subtitles') : onLoadSubtitles}
          />
          {!compact && (
            <Row
              icon={<Keyboard size={14} />}
              label="Keyboard shortcuts"
              value=""
              onClick={() => setPage('keys')}
            />
          )}

          {/* What this file actually is. */}
          <p className="mt-1.5 border-t border-white/[0.07] px-3.5 pt-2 pb-1 font-mono text-[10px] leading-relaxed text-muted-foreground break-words">
            {resolution ?? 'Unknown'}
            {bitrate > 0 && ` · ${bitrate.toFixed(1)} Mbps`}
            {` · ${formatSize(file.size)}`}
          </p>
        </div>
      )}

      {page === 'quality' && (
        <Sub title="Quality" onBack={() => setPage('root')} onClose={onClose}>
          {qualityChoices.map((option) => (
            <Choice
              key={option.id}
              label={option.label}
              hint={option.hint}
              selected={option.selected}
              onClick={option.onPick}
            />
          ))}
          <p className="mt-1 border-t border-white/[0.07] px-3.5 pt-2 pb-1.5 text-[10.5px] leading-snug text-muted-foreground">
            {qualityNote}
          </p>
          {onAddQuality && (
            <button
              type="button"
              role="menuitem"
              onClick={onAddQuality}
              className="player-menu-item flex w-full items-center gap-2 px-3.5 py-2 text-left text-xs font-medium text-primary"
            >
              <Plus size={13} className="shrink-0" />
              Add another quality…
            </button>
          )}
        </Sub>
      )}

      {page === 'keys' && (
        <Sub title="Keyboard shortcuts" onBack={() => setPage('root')} onClose={onClose}>
          <dl className="px-3.5 py-1 text-xs">
            {(
              [
                ['Play / pause', 'Space', 'K'],
                [`Back / forward ${SEEK_STEP}s`, '←', '→'],
                ['Back / forward 10s', 'J', 'L'],
                ['Volume', '↑', '↓'],
                ['Mute', 'M'],
                ['Full screen', 'F'],
                ['Subtitles', 'C'],
                ['Slower / faster', '<', '>'],
                ['Jump to 0-90%', '0', '9'],
              ] as string[][]
            ).map(([what, ...keys]) => (
              <div key={what} className="flex items-center justify-between gap-3 py-1">
                <dt className="text-muted-foreground">{what}</dt>
                <dd className="flex shrink-0 gap-1">
                  {keys.map((key) => (
                    <kbd key={key} className="player-kbd">
                      {key}
                    </kbd>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
          <p className="border-t border-white/[0.07] px-3.5 pt-2 pb-1.5 text-[10.5px] leading-snug text-muted-foreground">
            They work while the pointer is over the video. On a phone, double-tap the left or right
            side to skip {SEEK_STEP} seconds.
          </p>
        </Sub>
      )}

      {page === 'speed' && (
        <Sub title="Speed" onBack={() => setPage('root')} onClose={onClose}>
          {SPEEDS.map((value) => (
            <Choice
              key={value}
              label={value === 1 ? 'Normal' : `${value}x`}
              selected={Math.abs(value - speed) < 0.01}
              onClick={() => onSpeed(value)}
            />
          ))}
        </Sub>
      )}

      {page === 'audio' && (
        <Sub title="Audio" onBack={() => setPage('root')} onClose={onClose}>
          {audioTracks.map((track) => (
            <Choice
              key={track.id}
              label={track.label}
              selected={track.id === activeAudio}
              onClick={() => onAudio(track.id)}
            />
          ))}
        </Sub>
      )}

      {page === 'subtitles' && (
        <Sub title="Subtitles" onBack={() => setPage('root')} onClose={onClose}>
          <Choice
            label="Off"
            selected={!textTracks.some((t) => t.id === activeText)}
            onClick={() => onText(null)}
          />
          {textTracks.map((track) => (
            <Choice
              key={track.id}
              label={track.label}
              selected={track.id === activeText}
              onClick={() => onText(track.id)}
            />
          ))}
          <button
            type="button"
            role="menuitem"
            onClick={onLoadSubtitles}
            className="player-menu-item w-full text-left px-3.5 py-2 mt-1 border-t border-white/[0.07] text-xs text-muted-foreground"
          >
            Load a subtitle file…
          </button>
        </Sub>
      )}
    </div>
  );

  if (!compact) return body;

  // Portalled out of the player so neither its `overflow-hidden` nor any
  // ancestor transform can clip or re-anchor it - into the player box itself
  // while it is fullscreen (anything outside the fullscreen element is not
  // drawn at all), to the document otherwise. Rendered only after mount,
  // since `document` does not exist during the server pass.
  if (!mounted) return null;
  const target =
    document.fullscreenElement && portalTarget.current ? portalTarget.current : document.body;
  return createPortal(
    <>
      {/* Scrim: makes "tap outside to dismiss" a real target rather than a
          guess, and dims the video the way a sheet is expected to. */}
      <div className="fixed inset-0 z-40 bg-black/60" aria-hidden onClick={onClose} />
      {body}
    </>,
    target
  );
}

function Row({
  icon,
  label,
  value,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className="player-menu-item flex w-full items-center gap-2.5 px-3.5 py-2 text-xs"
    >
      <span className="shrink-0 text-muted-foreground">{icon}</span>
      <span className="shrink-0 text-foreground">{label}</span>
      <span className="ml-auto min-w-0 truncate text-muted-foreground">{value}</span>
      <ChevronRight size={13} className="-mr-1 shrink-0 text-muted-foreground/60" />
    </button>
  );
}

function Sub({
  title,
  onBack,
  onClose,
  children,
}: {
  title: string;
  onBack: () => void;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="py-1.5">
      <div className="flex items-center gap-1 px-2 pb-1.5 mb-1 border-b border-white/[0.07]">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back"
          className="player-menu-item h-7 w-7 inline-flex items-center justify-center rounded-md"
        >
          <ChevronLeft size={14} />
        </button>
        <span className="text-xs font-semibold flex-1">{title}</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close settings"
          className="player-menu-item h-7 w-7 inline-flex items-center justify-center rounded-md"
        >
          <X size={13} />
        </button>
      </div>
      {children}
    </div>
  );
}

function Choice({
  label,
  hint,
  selected,
  onClick,
}: {
  label: string;
  hint?: string;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={selected}
      onClick={onClick}
      className="player-menu-item w-full flex items-center gap-2 px-3.5 py-2 text-xs"
    >
      <Check
        size={13}
        className={selected ? 'text-primary shrink-0' : 'opacity-0 shrink-0'}
        aria-hidden
      />
      <span className="flex-1 text-left truncate">{label}</span>
      {hint && (
        <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
          {hint}
        </span>
      )}
    </button>
  );
}
