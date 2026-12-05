'use client';

/**
 * Shared video-call rendering pieces - one person's tile, and the control bar.
 *
 * A tile knows how to draw a participant and nothing about where it sits;
 * arranging them is CallStage's job. Every call surface - the sidebar panel, the
 * maximised call, the phone, the picture-in-picture window - is built from these
 * same pieces, so none of them can drift into a separate implementation.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Video,
  VideoOff,
  Mic,
  MicOff,
  Phone,
  X,
  RefreshCw,
  PictureInPicture2,
  Pin,
  PinOff,
  Plus,
  Volume1,
  Volume2,
  VolumeX,
  MonitorUp,
  MoreHorizontal,
  SmilePlus,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import { useRoom } from '@/context/RoomContext';
import { useIsTouchDevice } from '@/hooks/useMediaQuery';
import { useElementSize } from '@/hooks/useElementSize';
import { AppleEmojiText } from '@/components/AppleEmoji';
import EmojiPickerButton from '@/components/EmojiPickerButton';
import type { CallReaction, PeerConnectionStatus, ScreenShareBlocker } from '@/types/room';
import { usePiP } from './VideoCallPiP';

/** The one-tap row. Six that cover most of what gets thrown; the picker has the rest. */
const REACTION_EMOJI = ['👍', '❤️', '😂', '🎉', '👏', '😮'];

/**
 * Why the share button won't do anything, in the user's terms.
 *
 * The two cases used to share one message that named the wrong culprit in both.
 * `insecure` is a browser that shares screens perfectly well, on a page served
 * over plain http - being told to "open this on a computer" while sitting at one
 * is no help. And no mobile browser implements screen capture at all, on either
 * platform, so there is no setting to find and it is worth saying so plainly
 * rather than implying the user has one to change.
 */
export const SCREEN_SHARE_BLOCKED_TEXT: Record<
  ScreenShareBlocker,
  { short: string; full: string }
> = {
  insecure: {
    short: 'Needs an https connection',
    full: 'Screen sharing needs a secure connection. Open this room over https (or on localhost) and the button will work.',
  },
  unsupported: {
    short: 'Phones and tablets cannot share a screen',
    full: 'No phone or tablet browser can capture its own screen - Android and iOS both leave it out. Share from a computer, or point the back camera at what you want everyone to see.',
  },
};

/**
 * A stable colour for a name.
 *
 * With cameras off, a grid is a page of identical grey rectangles and the only
 * way to find someone is to read every label. Giving each person a colour makes
 * their tile recognisable at a glance and in peripheral vision - and because it
 * is derived from the name rather than assigned, everyone in the room sees the
 * same person in the same colour without a byte being exchanged about it.
 */
function nameHue(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) % 360;
  return hash;
}

/**
 * The stand-in for someone whose camera is off.
 *
 * Sized by the caller rather than fixed, because this is drawn at every scale
 * the call has: a full phone screen when you are alone with your camera off, a
 * quarter of it in a four-way grid, and a 64px thumbnail in the filmstrip. A
 * fixed 48px circle is a portrait in the last of those and a speck in the first.
 */
export function Avatar({ username, size = 48 }: { username?: string; size?: number }) {
  const name = username ?? '';
  const hue = nameHue(name);
  return (
    <div
      className="rounded-full flex items-center justify-center font-bold uppercase text-white select-none"
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.36),
        letterSpacing: '0.02em',
        background: `linear-gradient(145deg, hsl(${hue} 58% 55%), hsl(${(hue + 38) % 360} 52% 38%))`,
      }}
    >
      {name.slice(0, 2)}
    </div>
  );
}

/** Handset + a distinct X badge (not a slash-through) - matches the hang-up icon design. */
export function HangUpIcon({ size = 15 }: { size?: number }) {
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      <Phone size={size} strokeWidth={2} className="absolute inset-0" />
      <X size={Math.round(size * 0.6)} strokeWidth={2.5} className="absolute -top-0.5 -right-0.5" />
    </span>
  );
}

/**
 * Point a <video> at a stream and make sure it actually plays.
 *
 * Mobile browsers routinely ignore the autoplay attribute for a srcObject set
 * from script, and iOS in particular leaves the element paused showing a black
 * rectangle. Calling play() explicitly - again once metadata lands, since the
 * first attempt can land before there's anything to play - is what makes tiles
 * reliable on a phone. The rejection is expected and ignorable: it just means
 * the browser wants a user gesture, which joining the call already provided.
 */
function useAttachStream(
  ref: React.RefObject<HTMLVideoElement | null>,
  stream: MediaStream | null
) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    if (!stream) return;
    const play = () => {
      void el.play().catch(() => {});
    };
    play();
    el.addEventListener('loadedmetadata', play);
    return () => el.removeEventListener('loadedmetadata', play);
  }, [ref, stream]);
}

/**
 * The shape of the frame actually arriving in the element, width over height.
 *
 * Nothing else knows it. What a camera was *asked* for and what it sends are
 * routinely different - a phone asked for a portrait capture may hand back a
 * landscape frame with a rotation attached - so the only reliable source is the
 * decoded video itself. Filling a tall tile with a landscape frame (object-cover)
 * crops away everything but a band across the middle of the face, which is the
 * "why am I so zoomed in" problem; knowing the real shape is what lets a tile
 * letterbox instead, or lets a caller size the box to match.
 *
 * Null until the first frame is decoded. `resize` - not just `loadedmetadata` -
 * because rotating the phone mid-call changes the track's dimensions without
 * starting a new stream.
 */
function useVideoAspect(
  ref: React.RefObject<HTMLVideoElement | null>,
  /** Anything whose change means a different source is now in the element. */
  sourceKey: unknown
): number | null {
  const [aspect, setAspect] = useState<number | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const { videoWidth, videoHeight } = el;
      // Both are 0 until the first frame is decoded; keep the last known shape
      // rather than flipping the tile to a default for a moment.
      if (videoWidth && videoHeight) setAspect(videoWidth / videoHeight);
    };
    measure();
    el.addEventListener('loadedmetadata', measure);
    el.addEventListener('resize', measure);
    return () => {
      el.removeEventListener('loadedmetadata', measure);
      el.removeEventListener('resize', measure);
    };
  }, [ref, sourceKey]);

  return aspect;
}

/**
 * How much magnification is worth paying to fill a box, past which it isn't.
 *
 * `object-cover` and `object-contain` are usually presented as a choice between
 * cropping and black bars, and both are wrong most of the time. Cover a 4:3
 * webcam into the 9:16 of a phone held upright and the frame is blown up by 2.4x
 * - the sides are gone and what's left is a band across the middle of someone's
 * face, which is the "why is everyone so zoomed in" of a mobile call. Contain
 * the same frame and two thirds of the screen is black.
 *
 * So the amount of magnification decides. Up to 1.4x, cropping is invisible -
 * nobody has ever noticed the outer eighth of a webcam frame missing, and
 * filling the tile looks far better than bars. Past it, the crop starts eating
 * the subject, so the frame is fitted whole and the space around it is filled
 * with a blurred copy of itself instead of black (see `TileBackdrop`).
 *
 * 1.4 is roughly 16:9 into 4:3, or a square tile cropped from a 4:3 frame: the
 * everyday mismatches all sit under it, and only the genuinely wrong-way-round
 * ones - portrait phone into landscape tile, and back - sit above.
 */
const MAX_COVER_ZOOM = 1.4;

type Fit = 'cover' | 'contain';

/**
 * @param frameAspect What the camera is really sending, w/h. Null until the
 *   first frame is decoded.
 * @param boxAspect The tile it has to go in, w/h. Null until it is measured.
 * @param alwaysFit Content that must never be cropped whatever the cost in
 *   bars - a shared screen, where the edges are where the tabs and the toolbar
 *   are, and cutting them off defeats the entire point of sharing it.
 */
function chooseFit(frameAspect: number | null, boxAspect: number | null, alwaysFit: boolean): Fit {
  if (alwaysFit) return 'contain';
  // Before either is known, fill. A tile that starts letterboxed and snaps to
  // full-bleed a moment later is more jarring than the reverse.
  if (!frameAspect || !boxAspect) return 'cover';
  const zoom = Math.max(frameAspect / boxAspect, boxAspect / frameAspect);
  return zoom <= MAX_COVER_ZOOM ? 'cover' : 'contain';
}

/**
 * How big the camera-off avatar should be in a box of this size - about a third
 * of the shorter side, so it is a portrait on a full screen and still a legible
 * badge in a filmstrip thumbnail. Clamped at both ends: past ~112px it stops
 * reading as an avatar and starts reading as a mistake.
 */
function placeholderSize({ width, height }: { width: number; height: number }): number {
  const min = Math.min(width || 0, height || 0);
  if (!min) return 48;
  return Math.round(Math.min(Math.max(min * 0.34, 26), 112));
}

/** Too small for a name to be worth drawing: the strip, and the tail of a big grid. */
function isThumbnail({ width }: { width: number }): boolean {
  return width > 0 && width < 132;
}

/**
 * The blurred fill behind a letterboxed frame - the same picture, scaled to
 * cover and blurred past recognition, so the tile reads as one image with soft
 * edges rather than a stamp on a black card.
 *
 * A second <video> on the same MediaStream, which costs no extra decode: WebRTC
 * decodes the track once and both elements draw the frames it produces. Only
 * ever asked for on the one full-screen tile, though, because the blur itself is
 * a full-surface filter and nine of those on a phone is not free.
 */
function TileBackdrop({
  stream,
  /** Anything whose change means the stream must be re-attached - see LocalTile. */
  sourceKey,
}: {
  stream: MediaStream | null;
  sourceKey?: unknown;
}) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    void el.play().catch(() => {});
    // sourceKey is read for its identity alone; the stream may be mutated in
    // place, in which case it is the only thing that changes.
  }, [stream, sourceKey]);

  return (
    <video
      ref={ref}
      autoPlay
      muted
      playsInline
      aria-hidden
      className="absolute inset-0 w-full h-full object-cover scale-110 blur-2xl opacity-45 pointer-events-none"
    />
  );
}

/**
 * How a tile is framed.
 *
 * `card` keeps a fixed ratio and sizes itself - the filmstrip is made of these.
 * `fill` takes exactly the box it is given, which is how every cell of the
 * Meet-style grid is drawn: the layout decides the shape, the tile obeys.
 * Both are bordered and rounded.
 *
 * `stage` is the full-bleed spotlight: no border, no rounding, no ratio. How the
 * frame sits inside it is not a property of the variant - every tile crops what
 * it can and fits what it can't, by the same rule (see `chooseFit`).
 */
export type TileVariant = 'card' | 'fill' | 'stage';

/** The box a tile draws itself in, for each variant. */
function frameClass(variant: TileVariant, aspectClass: string): string {
  if (variant === 'stage') return 'h-full w-full';
  const shape = 'rounded-xl';
  return variant === 'fill' ? `h-full w-full ${shape}` : `${aspectClass} ${shape}`;
}

/**
 * The outline round a tile, in one place because three things compete for it and
 * only one can win.
 *
 * Speaking beats pinned beats resting. Someone talking is the thing you want to
 * find in a grid of nine right now; that you pinned them is something you
 * already know. The ring is drawn as a shadow rather than a border so that
 * turning it on cannot move the video by a pixel, which is what a border does at
 * the size these tiles reach on a phone.
 */
function ringClass(opts: { speaking?: boolean; pinned?: boolean; stage?: boolean }): string {
  const base = 'transition-shadow duration-200';
  // The full-bleed spotlight has no outline at all: a ring round the entire
  // screen isn't telling anyone anything they can't already see.
  if (opts.stage) return base;
  if (opts.speaking) return `${base} shadow-[inset_0_0_0_2.5px_var(--primary)]`;
  if (opts.pinned) return `${base} shadow-[inset_0_0_0_2px_var(--primary)]`;
  return `${base} shadow-[inset_0_0_0_1px_var(--border)]`;
}

/** The name plate at the foot of a tile - who this is, and what they aren't doing. */
function TileLabel({
  name,
  compact,
  sharing,
  muted,
  silenced,
}: {
  name: string;
  /** Thumbnail-sized: the badges alone, since the name would not be readable. */
  compact?: boolean;
  sharing?: boolean;
  /** Their own mic is off. */
  muted?: boolean;
  /** You muted them, for you only. */
  silenced?: boolean;
}) {
  return (
    <div className="absolute bottom-1.5 left-1.5 right-1.5 flex items-center gap-1 pointer-events-none">
      <span className="flex items-center gap-1 min-w-0 px-1.5 py-0.5 rounded-md bg-black/55 backdrop-blur-[2px] text-[10px] font-medium text-white">
        {!compact && (
          <span className="truncate">
            <AppleEmojiText text={name} size={12} />
          </span>
        )}
        {sharing && <MonitorUp size={10} className="shrink-0 text-primary" />}
        {muted && <MicOff size={10} className="shrink-0" />}
        {silenced && <VolumeX size={10} className="shrink-0 text-[var(--status-error)]" />}
      </span>
    </div>
  );
}

export function LocalTile({
  aspectClass = 'aspect-video',
  variant = 'card',
  /** Told the shape of the capture as soon as it is known - see useVideoAspect. */
  onAspectChange,
  /** Fill the space around a letterboxed frame with a blur of itself. */
  backdrop = false,
  /** Lit while you are talking, from the same meter that lights everyone else. */
  speaking = false,
  /** Drop the name plate - for the floating self-view, which is small and is obviously you. */
  bare = false,
}: {
  aspectClass?: string;
  variant?: TileVariant;
  onAspectChange?: (aspect: number) => void;
  backdrop?: boolean;
  speaking?: boolean;
  bare?: boolean;
}) {
  const { videoCallState, getLocalCallStream, currentUser } = useRoom();
  const videoRef = useRef<HTMLVideoElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const box = useElementSize(boxRef);
  const stage = variant === 'stage';

  const sharing = videoCallState.screenSharing;
  const epoch = videoCallState.mediaEpoch;

  // Re-attach whenever the call starts or the outgoing video changes - the
  // underlying MediaStream is mutated in place (and swapped entirely when a
  // screen share starts), so identity alone won't trigger this effect.
  //
  // mediaEpoch is what covers the swaps that change nothing else about the
  // state: flipping to the back camera replaces the track inside the same
  // stream, and a <video> already pointed at that stream carries on showing the
  // last frame of the track that was taken out of it. That is what made the
  // flip button look broken on a phone - the camera really had changed, the
  // preview just never said so.
  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = getLocalCallStream();
  }, [videoCallState.inCall, videoCallState.cameraOn, sharing, epoch, getLocalCallStream]);

  // Doubles as a preview of what the room actually receives, so it is fitted by
  // exactly the rule everyone else's tile is fitted by.
  const aspect = useVideoAspect(videoRef, `${sharing}-${epoch}`);
  const showVideo = sharing || videoCallState.cameraOn;

  useEffect(() => {
    if (aspect) onAspectChange?.(aspect);
  }, [aspect, onAspectChange]);

  // A shared screen is fitted whole wherever it is drawn - cropping the edges
  // off the thing everyone is being shown is never right. Anything else crops
  // as far as it can without magnifying, and no further.
  const fit = chooseFit(aspect, box.width && box.height ? box.width / box.height : null, sharing);

  // A front camera is shown mirrored, because that is how you expect to see
  // yourself move. A back camera is not: it is pointed at the room, where a
  // mirrored preview reverses every sign and everyone's face, and you are
  // holding it precisely to look at what is really there. A screen is never
  // mirrored either - it would reverse all the text on it.
  const mirrored = !sharing && videoCallState.cameraFacing !== 'environment';

  const avatarSize = placeholderSize(box);

  return (
    <div
      ref={boxRef}
      className={`relative overflow-hidden bg-muted ${frameClass(variant, aspectClass)} ${ringClass(
        { speaking, pinned: sharing, stage }
      )}`}
    >
      {showVideo && fit === 'contain' && backdrop && (
        <TileBackdrop stream={getLocalCallStream()} sourceKey={`${sharing}-${epoch}`} />
      )}
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        className={`relative w-full h-full ${
          fit === 'contain' ? 'object-contain' : 'object-cover'
        } ${mirrored ? '-scale-x-100' : ''} ${
          showVideo ? 'opacity-100' : 'opacity-0'
        } transition-opacity duration-200`}
      />
      {!showVideo && (
        <div className="absolute inset-0 flex items-center justify-center">
          <Avatar username={currentUser?.username} size={avatarSize} />
        </div>
      )}
      {!bare && (
        <TileLabel
          name={sharing ? 'You - sharing' : 'You'}
          compact={isThumbnail(box)}
          sharing={sharing}
          muted={!videoCallState.micOn}
        />
      )}
    </div>
  );
}

/**
 * The emoji people have thrown at the call, drifting up over the tiles.
 *
 * Pointer-events are off throughout: a reaction must never sit between someone
 * and the mute button underneath it.
 */
export function ReactionOverlay({ reactions }: { reactions: CallReaction[] }) {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden z-10">
      {reactions.map((r) => (
        <div
          key={r.id}
          className="absolute bottom-2 animate-reaction-float flex flex-col items-center gap-0.5"
          style={{ left: `${r.offset}%` }}
        >
          {/* Apple artwork, like every other emoji in the app - a native 🎉 on
              Windows is a different drawing to the one the sender picked. */}
          <AppleEmojiText text={r.emoji} size={32} className="drop-shadow-lg leading-none" />
          <span className="px-1 rounded bg-black/55 text-[9px] font-medium text-white whitespace-nowrap">
            <AppleEmojiText text={r.username} size={11} />
          </span>
        </div>
      ))}
    </div>
  );
}

/** Small translucent control that sits over a tile. */
/**
 * True once a tile has been connecting for long enough that it is worth saying
 * so.
 *
 * A connection that is going to work is up in a second or two; one that is
 * still spinning well past that is usually a pair of devices with no direct
 * path between them - a phone on mobile data and a computer at home - which
 * needs a TURN relay to get through. The tile cannot fix that, but a spinner
 * that never changes reads as a frozen app, whereas naming the wait says the
 * call knows where it is. The console carries the actionable half; see the
 * watchdog's relay diagnostic in services/webrtc.ts.
 */
function useSlowConnect(status: PeerConnectionStatus | undefined): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (status !== 'connecting') {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), 20000);
    return () => clearTimeout(timer);
  }, [status]);
  return slow;
}

/**
 * How loud one person is, for you only.
 *
 * Drawn inside the tile rather than portaled out of it: the call is also shown
 * in a picture-in-picture window, which is a second document, and a portal to
 * the main document's body would open the panel in the wrong window.
 */
function TileVolumePanel({
  username,
  volume,
  muted,
  onVolume,
  onToggleMuted,
  onClose,
}: {
  username: string;
  volume: number;
  muted: boolean;
  onVolume: (volume: number) => void;
  onToggleMuted: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = muted ? 0 : Math.round(volume * 100);

  useEffect(() => {
    const el = ref.current;
    const doc = el?.ownerDocument;
    if (!el || !doc) return;
    const onDown = (e: Event) => {
      const target = e.target as Element | null;
      if (!target || el.contains(target)) return;
      // The button that opened it closes it itself; treating that press as
      // "outside" would close it here and reopen it on the click.
      if (el.parentElement?.contains(target) && target.closest?.('[data-volume-toggle]')) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    doc.addEventListener('pointerdown', onDown, true);
    doc.addEventListener('keydown', onKey);
    return () => {
      doc.removeEventListener('pointerdown', onDown, true);
      doc.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const muteLabel = shown === 0 ? `Unmute ${username} for you` : `Mute ${username} for you`;

  return (
    <div
      ref={ref}
      role="group"
      aria-label={`Volume for ${username}`}
      // Same reason as TileButton: none of this is a tap on the video behind.
      onClick={(e) => e.stopPropagation()}
      className="absolute top-10 right-1.5 z-10 flex max-w-[calc(100%-0.75rem)] items-center gap-2 rounded-lg bg-black/75 px-2 py-1.5 text-white shadow-lg backdrop-blur-sm"
    >
      <button
        type="button"
        onClick={onToggleMuted}
        title={muteLabel}
        aria-label={muteLabel}
        aria-pressed={shown === 0}
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors ${
          shown === 0 ? 'bg-primary text-primary-foreground' : 'hover:bg-white/15'
        }`}
      >
        {shown === 0 ? <VolumeX size={13} /> : <Volume2 size={13} />}
      </button>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={shown}
        onChange={(e) => onVolume(Number(e.target.value) / 100)}
        aria-label={`Volume for ${username}`}
        aria-valuetext={`${shown}%`}
        className="volume-range w-24 min-w-0"
        style={{ ['--fill' as string]: `${shown}%` }}
      />
      <span className="w-8 shrink-0 text-right text-[10px] font-semibold font-mono-data tabular-nums">
        {shown}%
      </span>
    </div>
  );
}

function TileButton({
  onClick,
  title,
  active,
  expanded,
  children,
}: {
  onClick: () => void;
  title: string;
  active?: boolean;
  /** Set on a button that opens a panel; also marks it for the panel's outside-click test. */
  expanded?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      // The phone stage listens for taps on the video behind this to show and
      // hide its controls; muting someone is not one of those taps.
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      title={title}
      aria-label={title}
      aria-expanded={expanded}
      data-volume-toggle={expanded === undefined ? undefined : ''}
      className={`w-7 h-7 rounded-md flex items-center justify-center backdrop-blur-sm transition-colors ${
        active ? 'bg-primary text-primary-foreground' : 'bg-black/55 text-white hover:bg-black/75'
      }`}
    >
      {children}
    </button>
  );
}

interface RemoteTileProps {
  userId: string;
  username: string;
  cameraOn?: boolean;
  micOn?: boolean;
  screenSharing?: boolean;
  stream?: MediaStream;
  connectionStatus?: PeerConnectionStatus;
  aspectClass?: string;
  variant?: TileVariant;
  /** Fill the space around a letterboxed frame with a blur of itself. */
  backdrop?: boolean;
  /** Lit while they are talking - see useSpeaking. */
  speaking?: boolean;
}

export function RemoteTile({
  userId,
  username,
  cameraOn,
  micOn,
  screenSharing,
  stream,
  connectionStatus,
  aspectClass = 'aspect-video',
  variant = 'card',
  backdrop = false,
  speaking = false,
}: RemoteTileProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const box = useElementSize(boxRef);
  const {
    pinnedUserId,
    togglePinnedUser,
    mutedUserIds,
    toggleUserMuted,
    userVolumes,
    setUserVolume,
  } = useRoom();
  const [volumeOpen, setVolumeOpen] = useState(false);
  const closeVolume = useCallback(() => setVolumeOpen(false), []);
  useAttachStream(videoRef, stream ?? null);
  const aspect = useVideoAspect(videoRef, stream);
  const stage = variant === 'stage';

  const pinned = pinnedUserId === userId;
  const volume = userVolumes[userId] ?? 1;
  const hardMuted = mutedUserIds.includes(userId);
  // Turned all the way down is, to the ear, the same thing as muted.
  const silenced = hardMuted || volume === 0;

  const slowConnect = useSlowConnect(connectionStatus);

  const showVideo = Boolean((cameraOn || screenSharing) && stream);
  // A screen is fitted whole wherever it is drawn; a person is cropped to fill
  // the tile only as far as that can be done without magnifying them.
  const fit = chooseFit(
    aspect,
    box.width && box.height ? box.width / box.height : null,
    Boolean(screenSharing)
  );

  return (
    <div
      ref={boxRef}
      className={`group relative overflow-hidden bg-muted ${frameClass(variant, aspectClass)} ${ringClass(
        { speaking, pinned, stage }
      )}`}
    >
      {showVideo && fit === 'contain' && backdrop && (
        <TileBackdrop stream={stream ?? null} sourceKey={stream?.id} />
      )}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        // Silent everywhere: the call's one audio output is mounted at room
        // level (see CallAudio.tsx), so this tile - which unmounts whenever
        // another sidebar tab is open, and is drawn twice while the call is in
        // picture-in-picture - is only ever a picture.
        muted
        className={`relative w-full h-full ${
          fit === 'contain' ? 'object-contain' : 'object-cover'
        } ${showVideo ? 'opacity-100' : 'opacity-0'} transition-opacity duration-200`}
      />
      {!showVideo && (
        <div className="absolute inset-0 flex items-center justify-center">
          <Avatar username={username} size={placeholderSize(box)} />
        </div>
      )}

      {/* Per-tile controls. Always visible on touch, where there is no hover -
          but not on a thumbnail, where two 28px buttons would cover most of the
          face they are attached to. Those tiles are reached by pinning someone
          first, which makes them the tile that has room for its own controls. */}
      {!isThumbnail(box) && (
        <div
          className={`absolute top-1.5 right-1.5 z-10 flex items-center gap-1 opacity-100 transition-opacity ${
            // Held on screen while the slider is open, so it does not vanish
            // the moment the pointer drifts off the tile mid-drag.
            volumeOpen ? '' : 'md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100'
          }`}
        >
          <TileButton
            onClick={() => setVolumeOpen((open) => !open)}
            title={`Volume for ${username} (only you hear the change)`}
            active={silenced || volume < 1 || volumeOpen}
            expanded={volumeOpen}
          >
            {silenced ? (
              <VolumeX size={13} />
            ) : volume < 0.5 ? (
              <Volume1 size={13} />
            ) : (
              <Volume2 size={13} />
            )}
          </TileButton>
          <TileButton
            onClick={() => togglePinnedUser(userId)}
            title={pinned ? 'Unpin' : `Pin ${username}`}
            active={pinned}
          >
            {pinned ? <PinOff size={13} /> : <Pin size={13} />}
          </TileButton>
        </div>
      )}

      {volumeOpen && !isThumbnail(box) && (
        <TileVolumePanel
          username={username}
          volume={volume}
          muted={hardMuted}
          onVolume={(next) => {
            setUserVolume(userId, next);
            // Dragging the slider up is asking to hear them again.
            if (hardMuted && next > 0) toggleUserMuted(userId);
          }}
          onToggleMuted={() => {
            if (hardMuted) {
              toggleUserMuted(userId);
              // Unmuting someone left at zero would still be silence.
              if (volume === 0) setUserVolume(userId, 1);
            } else if (volume === 0) {
              setUserVolume(userId, 1);
            } else {
              toggleUserMuted(userId);
            }
          }}
          onClose={closeVolume}
        />
      )}

      {/* The stage names whoever is on it in its own bottom bar, where the
          controls can't sit on top of the label. */}
      {!stage && (
        <TileLabel
          name={username}
          compact={isThumbnail(box)}
          sharing={screenSharing}
          muted={micOn === false}
          silenced={silenced}
        />
      )}
      {/* Connecting and failed both sit over the tile rather than replacing it -
          a reconnecting peer's last frame underneath is a better answer to "are
          they still there" than an empty box. */}
      {(connectionStatus === 'connecting' || connectionStatus === 'failed') && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/45 backdrop-blur-[1px]">
          {connectionStatus === 'connecting' ? (
            <>
              <span className="w-5 h-5 rounded-full border-2 border-white/25 border-t-white animate-spin" />
              {!isThumbnail(box) && (
                <span className="text-[10px] font-semibold text-white text-center px-2 leading-tight">
                  {slowConnect ? 'Still trying to connect…' : 'Connecting…'}
                </span>
              )}
            </>
          ) : (
            <>
              <span className="w-5 h-5 rounded-full flex items-center justify-center bg-[var(--status-error)]/20 text-[var(--status-error)]">
                <X size={12} strokeWidth={3} />
              </span>
              {!isThumbnail(box) && (
                <span className="text-[10px] font-semibold text-[var(--status-error)]">
                  Connection failed
                </span>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Flip between the front and back camera, drawn on the self-view it changes.
 *
 * Offered on every device, not only where a second camera has already been
 * counted: a phone reports a single nameless videoinput until camera permission
 * lands, so the count is unreliable exactly when the button is wanted most, and
 * switchCamera falls back to flipping `facingMode` where the device list can't
 * be read. A machine with one webcam gets a button that does nothing visible,
 * which is the cheaper mistake. Dimmed with the camera off, the one state it
 * cannot act on.
 */
export function FlipCameraButton({
  className,
  iconSize = 14,
  onInteract,
}: {
  className: string;
  iconSize?: number;
  onInteract?: () => void;
}) {
  const { videoCallState, switchCamera } = useRoom();

  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        onInteract?.();
        switchCamera();
      }}
      title={videoCallState.cameraOn ? 'Switch camera' : 'Turn the camera on to switch it'}
      aria-label="Switch camera"
      aria-disabled={!videoCallState.cameraOn}
      className={`rounded-full flex items-center justify-center backdrop-blur-sm transition-colors ${
        videoCallState.cameraOn ? 'bg-black/55 text-white' : 'bg-black/35 text-white/50'
      } ${className}`}
    >
      <RefreshCw size={iconSize} />
    </button>
  );
}

/**
 * How the control bar is dressed, which is the only thing that changes between
 * the surfaces it appears on.
 *
 * `panel` is a bar in its own strip below the stage, on a card: the sidebar and
 * the picture-in-picture window. It borrows the app's own colours because it is
 * sitting on the app.
 *
 * `floating` is the same bar as a pill laid over the video: the phone, and the
 * desktop theatre. Nothing underneath it is a known colour - it is whatever
 * someone's living room happens to look like - so the buttons carry their own
 * translucent ground and are drawn in white, and the bar is slightly larger,
 * because a control over video has no edges of its own to be found by.
 *
 * Keeping both in one component is the point: the question "which buttons does
 * a call have" then has exactly one answer, and a button added for the sidebar
 * cannot go missing from the theatre.
 */
export type ControlsVariant = 'panel' | 'floating';

/** A control whose off state is a warning: the mic and the camera. */
const controlButtonClass = (variant: ControlsVariant, size: string, on: boolean) => {
  const base = `${size} rounded-full flex items-center justify-center transition-colors shrink-0`;
  if (variant === 'floating') {
    // Meet's muted look, pale red on either theme, because the ground behind it
    // is not the theme's.
    return `${base} ${on ? 'bg-white/15 text-white hover:bg-white/25' : 'bg-[#F9DEDC] text-[#8C1D18]'}`;
  }
  return `${base} ${
    on
      ? 'bg-muted hover:bg-muted/70 text-foreground'
      : 'bg-[var(--status-error)]/15 text-[var(--status-error)]'
  }`;
};

/** Everything else: neutral until it is doing something, then the accent. */
const plainButtonClass = (
  variant: ControlsVariant,
  size: string,
  active = false,
  disabled = false
) => {
  const base = `${size} rounded-full flex items-center justify-center transition-colors shrink-0`;
  if (active) return `${base} bg-primary text-primary-foreground`;
  if (variant === 'floating') {
    return `${base} ${
      disabled ? 'bg-white/5 text-white/40' : 'bg-white/15 text-white hover:bg-white/25'
    }`;
  }
  return `${base} ${
    disabled ? 'bg-muted/50 text-muted-foreground' : 'bg-muted hover:bg-muted/70 text-foreground'
  }`;
};

/**
 * The emoji quick-bar, opened from the reaction button.
 *
 * Same shape as the chat's reaction row: six one-tap favourites in Apple
 * artwork, then a `+` that opens the full Apple picker for everything else.
 *
 * It stays up until it is dismissed, rather than closing on the first pick.
 * Reactions are thrown in bursts - three claps, a row of laughing faces - and a
 * bar that closes itself turns each one into reopen, aim, tap.
 */
export function ReactionBar({
  onPick,
  /** The full picker portals to the page's <body>, which the PiP window is not. */
  showPicker,
  onPickerOpenChange,
}: {
  onPick: (emoji: string) => void;
  showPicker: boolean;
  onPickerOpenChange: (open: boolean) => void;
}) {
  return (
    <div className="absolute bottom-full mb-2 left-1/2 -translate-x-1/2 flex items-center gap-0.5 px-2 py-1.5 rounded-full bg-card border border-border shadow-lg">
      {REACTION_EMOJI.map((emoji) => (
        <button
          key={emoji}
          onClick={() => onPick(emoji)}
          title={`React ${emoji}`}
          aria-label={`React ${emoji}`}
          className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-muted transition-transform duration-100 hover:scale-125 active:scale-95"
        >
          <AppleEmojiText text={emoji} size={20} />
        </button>
      ))}
      {showPicker && (
        <EmojiPickerButton
          onEmojiSelect={onPick}
          onOpenChange={onPickerOpenChange}
          closeOnSelect={false}
          ariaLabel="More reactions"
          icon={<Plus size={15} />}
          buttonClassName="w-8 h-8 rounded-full flex items-center justify-center text-muted-foreground hover:text-primary hover:bg-muted transition-colors"
        />
      )}
    </div>
  );
}

/**
 * One line in the overflow menu.
 *
 * `checked` turns it from an action into a setting: it grows a switch, and the
 * menu is left open by the caller so the flip is what confirms the tap.
 */
function MenuRow({
  onClick,
  icon,
  label,
  hint,
  checked,
  disabled,
}: {
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  hint?: string;
  checked?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      role={checked === undefined ? undefined : 'switch'}
      aria-checked={checked}
      aria-disabled={disabled}
      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left hover:bg-muted transition-colors"
    >
      <span
        className={`shrink-0 ${disabled ? 'text-muted-foreground/50' : 'text-muted-foreground'}`}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span
          className={`block text-xs font-medium ${disabled ? 'text-muted-foreground' : 'text-foreground'}`}
        >
          {label}
        </span>
        {hint && (
          <span className="block text-[10px] text-muted-foreground leading-tight">{hint}</span>
        )}
      </span>
      {checked !== undefined && (
        <span
          className={`shrink-0 w-8 h-[18px] rounded-full p-0.5 transition-colors ${
            checked ? 'bg-primary' : 'bg-border'
          }`}
        >
          <span
            className={`block w-3.5 h-3.5 rounded-full bg-white shadow-sm transition-transform ${
              checked ? 'translate-x-3.5' : ''
            }`}
          />
        </span>
      )}
    </button>
  );
}

export function CallControls({
  /**
   * Set by the picture-in-picture window, whose document is not the page's.
   * Only the full emoji picker cares: it portals into `document.body` and
   * positions itself against the page's viewport, neither of which is where
   * this bar is drawn when the flag is set.
   */
  inPipWindow = false,
  /** See ControlsVariant - a strip below the stage, or a pill laid over it. */
  variant = 'panel',
  /** Called by every control, so a surface that hides its chrome can keep it up. */
  onInteract,
  /**
   * Fold everything occasional - screen share, pop-out, flipping the camera -
   * behind a single menu button.
   *
   * For surfaces too narrow to lay the whole row out. The floating bar at full
   * width is 344px of buttons; the sidebar it now floats over can be dragged
   * down to 300, at which point the row either wraps or runs off the end. What
   * stays out is what has to be answerable at a glance and reachable in one
   * press - are you muted, is your camera on, and the way out.
   */
  overflow = false,
  /**
   * True while this bar has something open on top of it - the reaction row, the
   * overflow menu.
   *
   * A surface that hides its chrome on a timer needs telling: `onInteract`
   * restarts that clock, which is no use to someone reading a menu without
   * moving the mouse. The surface it opened over would fade out from under it.
   */
  onOverlayOpenChange,
  /** Extra controls belonging to the surface rather than to the call, e.g. full screen. */
  children,
}: {
  inPipWindow?: boolean;
  variant?: ControlsVariant;
  onInteract?: () => void;
  overflow?: boolean;
  onOverlayOpenChange?: (open: boolean) => void;
  children?: React.ReactNode;
} = {}) {
  const {
    videoCallState,
    toggleCamera,
    toggleMic,
    switchCamera,
    leaveCall,
    toggleScreenShare,
    sendCallReaction,
  } = useRoom();
  const {
    isSupported: pipSupported,
    isActive: pipActive,
    toggle: togglePip,
    autoEnabled: autoPip,
    setAutoEnabled: setAutoPip,
  } = usePiP();
  const [reactionsOpen, setReactionsOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  // Flipping the camera is a property of the device, not of the window: a
  // desktop never gets the button (a second webcam is switched in the OS, and
  // the PiP window is 380px wide but still a desktop), a phone or tablet
  // always does. Every one of them has a camera on each face, and switchCamera
  // falls back to flipping `facingMode` where the device list can't be read.
  const isTouchDevice = useIsTouchDevice();

  // Dismiss the quick-bar and the overflow menu on a click elsewhere. Bound to
  // *this* document - inside picture-in-picture that is the floating window's,
  // not the page's.
  useEffect(() => {
    if ((!reactionsOpen && !menuOpen) || pickerOpen) return;
    const doc = barRef.current?.ownerDocument;
    if (!doc) return;
    const closeAll = () => {
      setReactionsOpen(false);
      setMenuOpen(false);
    };
    const onPointerDown = (e: Event) => {
      if (!barRef.current?.contains(e.target as Node)) closeAll();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeAll();
    };
    doc.addEventListener('mousedown', onPointerDown);
    doc.addEventListener('touchstart', onPointerDown);
    doc.addEventListener('keydown', onKeyDown);
    return () => {
      doc.removeEventListener('mousedown', onPointerDown);
      doc.removeEventListener('touchstart', onPointerDown);
      doc.removeEventListener('keydown', onKeyDown);
    };
  }, [reactionsOpen, menuOpen, pickerOpen]);

  // Reported as one flag rather than three, since a surface only wants to know
  // whether anything is up. Effect rather than inline so it fires on the ways
  // out that don't go through a handler here - Escape, a click elsewhere.
  useEffect(() => {
    onOverlayOpenChange?.(reactionsOpen || menuOpen || pickerOpen);
  }, [reactionsOpen, menuOpen, pickerOpen, onOverlayOpenChange]);

  // Deliberately leaves the bar open: the next tap should be another reaction,
  // not the work of getting the bar back. The button, a click outside and Escape
  // are the ways out.
  const react = (emoji: string) => sendCallReaction(emoji);

  const floating = variant === 'floating';
  /**
   * The floating bar at 44px is Meet's, and is right wherever there is room for
   * it. Folded into a sidebar there is not: four controls at 44 plus a 64px
   * hang-up and the gaps between them come to 292px, and the panel can be
   * dragged down to 300 - which leaves the row touching both edges of a column
   * it is supposed to be floating inside. 40 brings that to 268 with room to
   * spare, and is still a generous mouse target on the one surface that is
   * never touched by a finger.
   */
  const dense = floating && overflow;
  const btnSize = dense ? 'w-10 h-10' : floating ? 'w-11 h-11' : 'w-9 h-9';
  const leaveSize = dense ? 'w-14 h-10' : floating ? 'w-16 h-11' : 'w-9 h-9';
  const size = dense ? 17 : floating ? 19 : 15;
  /** Every control counts as a sign of life on a surface that hides its chrome. */
  const act = (fn: () => void) => () => {
    onInteract?.();
    fn();
  };

  return (
    <div
      ref={barRef}
      onClick={(e) => e.stopPropagation()}
      className={
        floating
          ? 'relative flex items-center justify-center gap-2 px-2.5 py-2 rounded-full bg-black/55 backdrop-blur-md'
          : 'relative flex items-center justify-center gap-2 px-4 py-3 border-t border-border shrink-0'
      }
    >
      {reactionsOpen && (
        <ReactionBar onPick={react} showPicker={!inPipWindow} onPickerOpenChange={setPickerOpen} />
      )}
      {menuOpen && (
        <div className="absolute bottom-full mb-2 left-1/2 -translate-x-1/2 w-[212px] p-1.5 rounded-2xl bg-card border border-border shadow-lg flex flex-col gap-0.5">
          {isTouchDevice && (
            <MenuRow
              onClick={act(() => {
                switchCamera();
                setMenuOpen(false);
              })}
              icon={<RefreshCw size={15} />}
              label="Switch camera"
              hint={videoCallState.cameraOn ? undefined : 'Turn the camera on first'}
              disabled={!videoCallState.cameraOn}
            />
          )}
          <MenuRow
            onClick={act(() => {
              if (videoCallState.canScreenShare) toggleScreenShare();
              else
                toast.info(
                  SCREEN_SHARE_BLOCKED_TEXT[videoCallState.screenShareBlocked ?? 'unsupported'].full
                );
              setMenuOpen(false);
            })}
            icon={<MonitorUp size={15} />}
            label={videoCallState.screenSharing ? 'Stop sharing screen' : 'Share screen'}
            hint={
              videoCallState.canScreenShare
                ? undefined
                : SCREEN_SHARE_BLOCKED_TEXT[videoCallState.screenShareBlocked ?? 'unsupported']
                    .short
            }
            disabled={!videoCallState.canScreenShare}
          />
          {pipSupported && (
            <>
              <MenuRow
                onClick={act(() => {
                  togglePip();
                  setMenuOpen(false);
                })}
                icon={<PictureInPicture2 size={15} />}
                label={pipActive ? 'Exit picture-in-picture' : 'Pop out'}
                hint={pipActive ? undefined : 'Float the call over anything'}
              />
              {/* Left open on tap - the switch moving is the confirmation. */}
              <MenuRow
                onClick={act(() => setAutoPip(!autoPip))}
                icon={<Zap size={15} />}
                label="Pop out automatically"
                hint="When you look away"
                checked={autoPip}
              />
            </>
          )}
        </div>
      )}
      <button
        onClick={act(toggleMic)}
        title={videoCallState.micOn ? 'Mute mic (Ctrl+D)' : 'Unmute mic (Ctrl+D)'}
        aria-label={videoCallState.micOn ? 'Mute mic' : 'Unmute mic'}
        className={controlButtonClass(variant, btnSize, videoCallState.micOn)}
      >
        {videoCallState.micOn ? <Mic size={size} /> : <MicOff size={size} />}
      </button>
      <button
        onClick={act(toggleCamera)}
        title={videoCallState.cameraOn ? 'Turn camera off (Ctrl+E)' : 'Turn camera on (Ctrl+E)'}
        aria-label={videoCallState.cameraOn ? 'Turn camera off' : 'Turn camera on'}
        className={controlButtonClass(variant, btnSize, videoCallState.cameraOn)}
      >
        {videoCallState.cameraOn ? <Video size={size} /> : <VideoOff size={size} />}
      </button>
      {/* Phones and tablets only - see isTouchDevice above. Dimmed with the
          camera off, which is the one state switchCamera can't act on. */}
      {isTouchDevice && !overflow && (
        <button
          onClick={act(switchCamera)}
          title={videoCallState.cameraOn ? 'Switch camera' : 'Turn the camera on to switch it'}
          aria-label="Switch camera"
          aria-disabled={!videoCallState.cameraOn}
          className={plainButtonClass(variant, btnSize, false, !videoCallState.cameraOn)}
        >
          <RefreshCw size={size} />
        </button>
      )}
      <button
        onClick={act(() => setReactionsOpen((open) => !open))}
        title="React"
        aria-label="React"
        aria-expanded={reactionsOpen}
        className={plainButtonClass(variant, btnSize, reactionsOpen)}
      >
        <SmilePlus size={size} />
      </button>
      {/* Everything occasional, behind one button - see `overflow`. */}
      {overflow && (
        <button
          onClick={act(() => setMenuOpen((open) => !open))}
          title="More options"
          aria-label="More options"
          aria-expanded={menuOpen}
          className={plainButtonClass(variant, btnSize, menuOpen)}
        >
          <MoreHorizontal size={size} />
        </button>
      )}

      {/* Present on every device, so the bar reads the same everywhere - but no
          mobile browser implements getDisplayMedia, so where it's missing the
          button is dimmed and says why instead of failing silently. */}
      {!overflow && (
        <button
          onClick={act(
            videoCallState.canScreenShare
              ? toggleScreenShare
              : () =>
                  toast.info(
                    SCREEN_SHARE_BLOCKED_TEXT[videoCallState.screenShareBlocked ?? 'unsupported']
                      .full
                  )
          )}
          title={
            !videoCallState.canScreenShare
              ? SCREEN_SHARE_BLOCKED_TEXT[videoCallState.screenShareBlocked ?? 'unsupported'].short
              : videoCallState.screenSharing
                ? 'Stop sharing screen'
                : 'Share screen'
          }
          aria-label={videoCallState.screenSharing ? 'Stop sharing screen' : 'Share screen'}
          aria-disabled={!videoCallState.canScreenShare}
          className={plainButtonClass(
            variant,
            btnSize,
            videoCallState.screenSharing,
            !videoCallState.canScreenShare
          )}
        >
          <MonitorUp size={size} />
        </button>
      )}
      {/* The pop-out button, with the auto setting pinned to its corner rather
          than given a slot of its own: the bar is already at the width a 320px
          sidebar can hold, and the setting is about this button. */}
      {pipSupported && !overflow && (
        <div className="relative shrink-0">
          <button
            onClick={act(togglePip)}
            title={pipActive ? 'Exit picture-in-picture' : 'Picture-in-picture'}
            aria-label={pipActive ? 'Exit picture-in-picture' : 'Picture-in-picture'}
            className={plainButtonClass(variant, btnSize, pipActive)}
          >
            <PictureInPicture2 size={size} />
          </button>
          <button
            onClick={act(() => setAutoPip(!autoPip))}
            title={
              autoPip
                ? 'Auto pop-out is on - the call floats by itself when you look away'
                : 'Auto pop-out is off - the call only floats when you press the button'
            }
            aria-label="Pop out automatically"
            aria-pressed={autoPip}
            className={`absolute -top-1 -right-1 w-4 h-4 rounded-full flex items-center justify-center transition-colors ${
              floating ? 'border border-black/40' : 'border border-card'
            } ${
              autoPip
                ? 'bg-primary text-primary-foreground'
                : floating
                  ? 'bg-black/70 text-white/70 hover:text-white'
                  : 'bg-muted text-muted-foreground hover:text-foreground'
            }`}
          >
            <Zap size={9} strokeWidth={2.5} />
          </button>
        </div>
      )}

      {/* Whatever the surface itself wants to offer - full screen, going back
          to the room. Placed before the hang-up so that the one destructive
          button stays last wherever this bar is drawn. */}
      {children}

      <button
        onClick={leaveCall}
        title="Leave call"
        aria-label="Leave call"
        className={`${leaveSize} shrink-0 rounded-full flex items-center justify-center bg-[#D32F2F] text-white hover:opacity-90 transition-opacity`}
      >
        <HangUpIcon size={size} />
      </button>
    </div>
  );
}
