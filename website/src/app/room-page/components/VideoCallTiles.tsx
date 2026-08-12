'use client';

/**
 * Shared video-call rendering pieces - one person's tile, and the control bar.
 *
 * A tile knows how to draw a participant and nothing about where it sits;
 * arranging them is CallStage's job. Every call surface - the sidebar panel, the
 * maximised call, the phone, the picture-in-picture window - is built from these
 * same pieces, so none of them can drift into a separate implementation.
 */

import React, { useEffect, useRef, useState } from 'react';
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
  Volume2,
  VolumeX,
  MonitorUp,
  SmilePlus,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import { useRoom } from '@/context/RoomContext';
import { useIsTouchDevice } from '@/hooks/useMediaQuery';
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

export function Avatar({ username }: { username?: string }) {
  return (
    <div className="w-12 h-12 rounded-full bg-secondary flex items-center justify-center text-sm font-bold text-foreground uppercase">
      {username?.slice(0, 2)}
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

/** How a frame of this shape should fill its tile. */
function objectFitClass(letterbox: boolean): string {
  return letterbox ? 'object-contain bg-black' : 'object-cover';
}

/**
 * How a tile is framed.
 *
 * `card` keeps a fixed ratio and sizes itself - the filmstrip is made of these.
 * `fill` takes exactly the box it is given, which is how every cell of the
 * Meet-style grid is drawn: the layout decides the shape, the tile obeys.
 * Both are bordered and rounded.
 *
 * `stage` is the full-bleed spotlight: no border, no rounding, no ratio, and the
 * frame is always letterboxed rather than cropped, since the whole point of
 * putting someone on the stage is to see all of them.
 */
export type TileVariant = 'card' | 'fill' | 'stage';

/** The box a tile draws itself in, for each variant. */
function frameClass(variant: TileVariant, aspectClass: string, highlighted: boolean): string {
  if (variant === 'stage') return 'h-full w-full';
  const border = `rounded-xl border ${highlighted ? 'border-primary' : 'border-border'}`;
  return variant === 'fill' ? `h-full w-full ${border}` : `${aspectClass} ${border}`;
}

export function LocalTile({
  aspectClass = 'aspect-video',
  variant = 'card',
  /** Told the shape of the capture as soon as it is known - see useVideoAspect. */
  onAspectChange,
}: {
  aspectClass?: string;
  variant?: TileVariant;
  onAspectChange?: (aspect: number) => void;
}) {
  const { videoCallState, getLocalCallStream, currentUser } = useRoom();
  const videoRef = useRef<HTMLVideoElement>(null);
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

  // Your own phone in portrait is letterboxed in a tile for the same reason
  // everyone else's is - and it doubles as a preview of what the room receives.
  const aspect = useVideoAspect(videoRef, `${sharing}-${epoch}`);
  const showVideo = sharing || videoCallState.cameraOn;

  useEffect(() => {
    if (aspect) onAspectChange?.(aspect);
  }, [aspect, onAspectChange]);

  // The self-view fills its stage rather than letterboxing into it.
  //
  // This is the one tile that is only ever a preview of yourself, so a crop
  // costs nothing the way it would on someone you are trying to watch - and
  // where the camera answers a portrait request with a landscape frame anyway
  // (many do, whatever the constraints ask for), letterboxing spends most of a
  // phone's screen on black bars above and below a band of picture. The
  // floating self-view is unaffected: its box is already cut to the measured
  // shape of the frame, so there is nothing there to crop.
  //
  // A shared screen is still letterboxed everywhere - cropping the edges off
  // the thing everyone is being shown is never right.
  const letterbox = sharing || (!stage && aspect !== null && aspect < 1);

  // A front camera is shown mirrored, because that is how you expect to see
  // yourself move. A back camera is not: it is pointed at the room, where a
  // mirrored preview reverses every sign and everyone's face, and you are
  // holding it precisely to look at what is really there. A screen is never
  // mirrored either - it would reverse all the text on it.
  const mirrored = !sharing && videoCallState.cameraFacing !== 'environment';

  return (
    <div
      className={`relative overflow-hidden bg-muted ${frameClass(variant, aspectClass, sharing)}`}
    >
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        className={`w-full h-full ${objectFitClass(letterbox)} ${
          mirrored ? '-scale-x-100' : ''
        } ${showVideo ? '' : 'opacity-0'}`}
      />
      {!showVideo && (
        <div className="absolute inset-0 flex items-center justify-center">
          <Avatar username={currentUser?.username} />
        </div>
      )}
      <div className="absolute bottom-1.5 left-1.5 flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-black/60 text-[10px] font-medium text-white">
        {sharing ? 'You - sharing' : 'You'}
        {sharing && <MonitorUp size={10} className="text-primary" />}
        {!videoCallState.micOn && <MicOff size={10} />}
      </div>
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
            {r.username}
          </span>
        </div>
      ))}
    </div>
  );
}

/** Small translucent control that sits over a tile. */
function TileButton({
  onClick,
  title,
  active,
  children,
}: {
  onClick: () => void;
  title: string;
  active?: boolean;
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
}: RemoteTileProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const { pinnedUserId, togglePinnedUser, mutedUserIds, toggleUserMuted } = useRoom();
  useAttachStream(videoRef, stream ?? null);
  const aspect = useVideoAspect(videoRef, stream);
  const portrait = aspect !== null && aspect < 1;
  const stage = variant === 'stage';

  const pinned = pinnedUserId === userId;
  const muted = mutedUserIds.includes(userId);

  const showVideo = Boolean((cameraOn || screenSharing) && stream);

  return (
    <div
      className={`group relative overflow-hidden bg-muted ${frameClass(variant, aspectClass, pinned)}`}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        // Silent everywhere: the call's one audio output is mounted at room
        // level (see CallAudio.tsx), so this tile - which unmounts whenever
        // another sidebar tab is open, and is drawn twice while the call is in
        // picture-in-picture - is only ever a picture.
        muted
        // A shared screen, and anyone calling from an upright phone, is
        // letterboxed rather than cropped: cover would cut off the edges of
        // exactly the content - or the person - you're trying to look at. On the
        // stage that goes for every frame: a landscape webcam stretched to fill
        // a phone held upright would be cropped down to a band of forehead.
        className={`w-full h-full ${objectFitClass(stage || Boolean(screenSharing) || portrait)} ${
          showVideo ? '' : 'opacity-0'
        }`}
      />
      {!showVideo && (
        <div className="absolute inset-0 flex items-center justify-center">
          <Avatar username={username} />
        </div>
      )}

      {/* Per-tile controls. Always visible on touch, where there is no hover. */}
      <div className="absolute top-1.5 right-1.5 flex items-center gap-1 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100 transition-opacity">
        <TileButton
          onClick={() => toggleUserMuted(userId)}
          title={muted ? `Unmute ${username} for you` : `Mute ${username} for you`}
          active={muted}
        >
          {muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
        </TileButton>
        <TileButton
          onClick={() => togglePinnedUser(userId)}
          title={pinned ? 'Unpin' : `Pin ${username}`}
          active={pinned}
        >
          {pinned ? <PinOff size={13} /> : <Pin size={13} />}
        </TileButton>
      </div>

      {/* The stage names whoever is on it in its own bottom bar, where the
          controls can't sit on top of the label. */}
      {!stage && (
        <div className="absolute bottom-1.5 left-1.5 flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-black/60 text-[10px] font-medium text-white max-w-[80%]">
          <span className="truncate">{username}</span>
          {screenSharing && <MonitorUp size={10} className="shrink-0 text-primary" />}
          {micOn === false && <MicOff size={10} className="shrink-0" />}
          {muted && <VolumeX size={10} className="shrink-0 text-[var(--status-error)]" />}
        </div>
      )}
      {connectionStatus === 'connecting' && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/40">
          <span className="text-[10px] font-semibold text-white">Connecting…</span>
        </div>
      )}
      {connectionStatus === 'failed' && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/40">
          <span className="text-[10px] font-semibold text-[var(--status-error)]">
            Connection failed
          </span>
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

const controlButtonClass = (active: boolean) =>
  `w-9 h-9 rounded-full flex items-center justify-center transition-colors ${
    active
      ? 'bg-muted hover:bg-muted/70 text-foreground'
      : 'bg-[var(--status-error)]/15 text-[var(--status-error)]'
  }`;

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

export function CallControls({
  /**
   * Set by the picture-in-picture window, whose document is not the page's.
   * Only the full emoji picker cares: it portals into `document.body` and
   * positions itself against the page's viewport, neither of which is where
   * this bar is drawn when the flag is set.
   */
  inPipWindow = false,
}: {
  inPipWindow?: boolean;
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
  const barRef = useRef<HTMLDivElement>(null);
  // Flipping the camera is a property of the device, not of the window: a
  // desktop never gets the button (a second webcam is switched in the OS, and
  // the PiP window is 380px wide but still a desktop), a phone or tablet
  // always does. Every one of them has a camera on each face, and switchCamera
  // falls back to flipping `facingMode` where the device list can't be read.
  const isTouchDevice = useIsTouchDevice();

  // Dismiss the quick-bar on a click elsewhere. Bound to *this* document -
  // inside picture-in-picture that is the floating window's, not the page's.
  useEffect(() => {
    if (!reactionsOpen || pickerOpen) return;
    const doc = barRef.current?.ownerDocument;
    if (!doc) return;
    const onPointerDown = (e: Event) => {
      if (!barRef.current?.contains(e.target as Node)) setReactionsOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setReactionsOpen(false);
    };
    doc.addEventListener('mousedown', onPointerDown);
    doc.addEventListener('touchstart', onPointerDown);
    doc.addEventListener('keydown', onKeyDown);
    return () => {
      doc.removeEventListener('mousedown', onPointerDown);
      doc.removeEventListener('touchstart', onPointerDown);
      doc.removeEventListener('keydown', onKeyDown);
    };
  }, [reactionsOpen, pickerOpen]);

  // Deliberately leaves the bar open: the next tap should be another reaction,
  // not the work of getting the bar back. The button, a click outside and Escape
  // are the ways out.
  const react = (emoji: string) => sendCallReaction(emoji);

  return (
    <div
      ref={barRef}
      className="relative flex items-center justify-center gap-2 px-4 py-3 border-t border-border shrink-0"
    >
      {reactionsOpen && (
        <ReactionBar onPick={react} showPicker={!inPipWindow} onPickerOpenChange={setPickerOpen} />
      )}
      <button
        onClick={toggleMic}
        title={videoCallState.micOn ? 'Mute mic' : 'Unmute mic'}
        className={controlButtonClass(videoCallState.micOn)}
      >
        {videoCallState.micOn ? <Mic size={15} /> : <MicOff size={15} />}
      </button>
      <button
        onClick={toggleCamera}
        title={videoCallState.cameraOn ? 'Turn camera off' : 'Turn camera on'}
        className={controlButtonClass(videoCallState.cameraOn)}
      >
        {videoCallState.cameraOn ? <Video size={15} /> : <VideoOff size={15} />}
      </button>
      {/* Phones and tablets only - see isTouchDevice above. Dimmed with the
          camera off, which is the one state switchCamera can't act on. */}
      {isTouchDevice && (
        <button
          onClick={switchCamera}
          title={videoCallState.cameraOn ? 'Switch camera' : 'Turn the camera on to switch it'}
          aria-label="Switch camera"
          aria-disabled={!videoCallState.cameraOn}
          className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors ${
            videoCallState.cameraOn
              ? 'bg-muted hover:bg-muted/70 text-foreground'
              : 'bg-muted/50 text-muted-foreground'
          }`}
        >
          <RefreshCw size={15} />
        </button>
      )}
      <button
        onClick={() => setReactionsOpen((open) => !open)}
        title="React"
        aria-expanded={reactionsOpen}
        className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors ${
          reactionsOpen
            ? 'bg-primary text-primary-foreground'
            : 'bg-muted hover:bg-muted/70 text-foreground'
        }`}
      >
        <SmilePlus size={15} />
      </button>
      {/* Present on every device, so the bar reads the same everywhere - but no
          mobile browser implements getDisplayMedia, so where it's missing the
          button is dimmed and says why instead of failing silently. */}
      <button
        onClick={
          videoCallState.canScreenShare
            ? toggleScreenShare
            : () =>
                toast.info(
                  SCREEN_SHARE_BLOCKED_TEXT[videoCallState.screenShareBlocked ?? 'unsupported'].full
                )
        }
        title={
          !videoCallState.canScreenShare
            ? SCREEN_SHARE_BLOCKED_TEXT[videoCallState.screenShareBlocked ?? 'unsupported'].short
            : videoCallState.screenSharing
              ? 'Stop sharing screen'
              : 'Share screen'
        }
        aria-disabled={!videoCallState.canScreenShare}
        className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors ${
          !videoCallState.canScreenShare
            ? 'bg-muted/50 text-muted-foreground'
            : videoCallState.screenSharing
              ? 'bg-primary text-primary-foreground'
              : 'bg-muted hover:bg-muted/70 text-foreground'
        }`}
      >
        <MonitorUp size={15} />
      </button>
      {/* The pop-out button, with the auto setting pinned to its corner rather
          than given a slot of its own: the bar is already at the width a 320px
          sidebar can hold, and the setting is about this button. */}
      {pipSupported && (
        <div className="relative">
          <button
            onClick={togglePip}
            title={pipActive ? 'Exit picture-in-picture' : 'Picture-in-picture'}
            className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors ${
              pipActive
                ? 'bg-primary text-primary-foreground'
                : 'bg-muted hover:bg-muted/70 text-foreground'
            }`}
          >
            <PictureInPicture2 size={15} />
          </button>
          <button
            onClick={() => setAutoPip(!autoPip)}
            title={
              autoPip
                ? 'Auto pop-out is on - the call floats by itself when you look away'
                : 'Auto pop-out is off - the call only floats when you press the button'
            }
            aria-label="Pop out automatically"
            aria-pressed={autoPip}
            className={`absolute -top-1 -right-1 w-4 h-4 rounded-full flex items-center justify-center border border-card transition-colors ${
              autoPip
                ? 'bg-primary text-primary-foreground'
                : 'bg-muted text-muted-foreground hover:text-foreground'
            }`}
          >
            <Zap size={9} strokeWidth={2.5} />
          </button>
        </div>
      )}
      <button
        onClick={leaveCall}
        title="Leave call"
        className="w-9 h-9 rounded-full flex items-center justify-center bg-[#D32F2F] text-white hover:opacity-90 transition-opacity"
      >
        <HangUpIcon size={15} />
      </button>
    </div>
  );
}
