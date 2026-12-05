'use client';

/**
 * RoomContext - live room state, backed by a Supabase Realtime channel.
 *
 * Everything the room UI reads (users, playback, sync, chat, event log) is
 * derived from two realtime primitives:
 *   - Presence  → the connected-user roster
 *   - Broadcast → sync events (PLAY/PAUSE/SEEK/POSITION_UPDATE/PLAYBACK_SPEED),
 *                 chat messages, and platform changes
 *
 * There is no database and no auth. Identity is an anonymous userId + username
 * held in sessionStorage. The room exists only while someone is connected.
 *
 * Playback is host-authoritative: the host broadcasts position heartbeats and
 * discrete events; viewers apply them and measure their drift against the host.
 */

import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
  useMemo,
} from 'react';
import type {
  RoomContextState,
  Room,
  PresenceUser,
  PlaybackState,
  SyncState,
  ExtensionState,
  HostVideo,
  InPagePlayerState,
  SyncEvent,
  ChatMessage,
  ChatReplyRef,
  ChatImageRef,
  SyncEventType,
  UserRole,
  VideoCallState,
  CallMediaError,
  CallReaction,
} from '@/types/room';
import { extractMentionIds } from '@/utils/mentions';
import { createRealtimeChannel, type RealtimeChannel } from '@/services/realtimeService';
import { createBackgroundTicker } from '@/services/backgroundTicker';
import { createCallManager, type CallManager, type JoinPreferences } from '@/services/webrtc';
import { createFileShareManager, type FileShareManager } from '@/services/fileShare';
import {
  connectExtensionBridge,
  sendSyncEventToExtension,
  sendHostVideoToExtension,
  sendRoomInfoToExtension,
  forgetRoomInExtension,
} from '@/services/extensionBridge';
import {
  claimSessionIdentity,
  refreshIdentityClaim,
  releaseIdentityClaim,
  clearRoomSession,
  getRoomHostSeq,
  setRoomHostSeq,
  setRoomHostOnly,
  type SessionIdentity,
} from '@/utils/session';
import { youTubeWatchUrl } from '@/services/youtube';
import { warmEmojiAssets } from '@/services/emojiAssets';
import { addressesAi, useRoomFeatures, type RoomFeatures } from './roomFeatures';
import { readPollOptions, useChatExtras, type ChatExtras } from './chatExtras';
import { readImageRef } from '@/services/chatMedia';
import { toast } from 'sonner';
import { Crown } from 'lucide-react';

/**
 * The message shown to whoever was just handed the host role. Worth more than
 * one line: it is the moment where what the buttons in front of you do changes.
 *
 * Rendered as sonner's title so sonner keeps ownership of the toast box, its
 * width and its alignment. Supplying our own card instead left it floating,
 * narrower than the slot it sat in and short of the right edge.
 */
function hostPromotionMessage() {
  return (
    <span className="block">
      <span className="block text-sm font-semibold text-foreground">You&apos;re the host now</span>
      <span className="block mt-0.5 text-[11px] leading-snug text-muted-foreground">
        Your play, pause and seek drive the room.
      </span>
    </span>
  );
}

/**
 * Crown accent for host-change toasts. Sized to sonner's icon slot, which is
 * 16px square: anything larger overflows it and pushes the text off centre.
 */
function crownIcon() {
  return <Crown size={16} className="text-[var(--status-host)]" />;
}

/** What a chat message can carry besides its text. */
export interface ChatAttachment {
  /** The picture's description and its bytes; the bytes never leave this device unasked. */
  image?: { ref: Omit<ChatImageRef, 'id'>; blob: Blob };
  poll?: { options: string[] };
}

/** A remote sync event, delivered to the in-page player so it can apply it. */
export type RemoteSyncHandler = (event: SyncEventType, payload: Record<string, unknown>) => void;

interface RoomContextValue extends RoomContextState {
  /** "BRB" holds and SyncFlix AI. See context/roomFeatures. */
  features: RoomFeatures;
  /** Typing indicator, polls and chat pictures. See context/chatExtras. */
  chat: ChatExtras;
  /**
   * Send a chat message, optionally as a reply to another one. A picture or a
   * poll rides along in `attach`; with a picture the text may be empty. Returns
   * the new message's id, or null when there was nothing to send.
   */
  sendChatMessage: (
    message: string,
    replyTo?: ChatReplyRef | null,
    attach?: ChatAttachment
  ) => string | null;
  /** Add our reaction to a message, or take it back if it's already there. */
  toggleReaction: (messageId: string, emoji: string) => void;
  /** Drop a message from our own list only. Never leaves this client. */
  deleteMessageForMe: (messageId: string) => void;
  /** Withdraw one of our own messages room-wide. No-op on anyone else's. */
  deleteMessageForEveryone: (messageId: string) => void;
  copyRoomCode: () => void;
  leaveRoom: () => void;
  broadcastEvent: (type: SyncEventType, payload: Record<string, unknown>) => void;

  // ─── Host controls ──────────────────────────────────────────────────────────
  /** Hand the host role to another participant. Host-only; no-op otherwise. */
  transferHost: (userId: string) => void;
  /** Turn the host-only playback lock on or off. Host-only; no-op otherwise. */
  setHostOnlyControl: (hostOnly: boolean) => void;

  // ─── Video call ─────────────────────────────────────────────────────────────
  videoCallState: VideoCallState;
  /** Live remote streams keyed by userId, for rendering video tiles. */
  remoteStreams: Record<string, MediaStream>;
  /**
   * Enter the call. Preferences are for *resuming* one - the sidebar handover
   * passes the camera and mic it left the room tab with; an ordinary join
   * passes nothing and gets both.
   */
  joinCall: (prefs?: JoinPreferences) => void;
  leaveCall: () => void;
  toggleCamera: () => void;
  toggleMic: () => void;
  /** Switch front/back camera. No-op on desktop or when the camera is off. */
  switchCamera: () => void;
  /** Start/stop sharing this screen in place of the camera. Desktop only. */
  toggleScreenShare: () => void;

  // ─── Call view (local to this client) ──────────────────────────────────────
  /** Whose tile is enlarged into the speaker view, if anyone. */
  pinnedUserId: string | null;
  togglePinnedUser: (userId: string) => void;
  /** Participants silenced *for us only* - they are not told, and can still talk to everyone else. */
  mutedUserIds: string[];
  toggleUserMuted: (userId: string) => void;
  /**
   * How loud each participant is *for us only*, 0 to 1. Anyone not listed is at
   * full volume. Like muting, it is a decision about your own speakers.
   */
  userVolumes: Record<string, number>;
  setUserVolume: (userId: string, volume: number) => void;
  /** Emoji currently floating over the tiles. */
  callReactions: CallReaction[];
  sendCallReaction: (emoji: string) => void;
  /** Not reactive state - read imperatively (e.g. to set a <video> srcObject). */
  getLocalCallStream: () => MediaStream | null;

  // ─── In-page player plumbing ───────────────────────────────────────────────
  /** Declare the video the in-page player holds (null tears the player down). */
  setInPageVideo: (videoId: string | null) => void;
  /**
   * Declare a local file as the in-page player's source.
   *
   * Separate from `setInPageVideo` because the two sources carry different
   * identities: a YouTube id resolves to a URL anyone can open, while a local
   * id only ever answers "are we watching the same thing?" - there is no URL to
   * hand a viewer, and the platform label the room shows differs too.
   */
  setInPageLocal: (videoId: string | null, title: string | null) => void;
  /**
   * Take the room off its video - the host's "Change video". Host-only.
   *
   * Separate from tearing a player down, which no longer says anything to the
   * room: a host closing the player, switching source or reloading the page
   * leaves the room on its video, and only this clears it for everyone.
   */
  clearRoomVideo: () => void;
  /**
   * Report the in-page player's real position. Updates local state only - the
   * host's heartbeat interval is what puts it on the wire, exactly as with the
   * extension's POSITION_UPDATE.
   */
  reportInPagePosition: (currentTime: number, playing: boolean, duration?: number) => void;
  /** Subscribe to remote sync events. Returns an unsubscribe function. */
  subscribeRemoteSync: (handler: RemoteSyncHandler) => () => void;
  /**
   * Register a function the host heartbeat can call to read the player's real
   * position at send time. Returns an unregister function.
   */
  registerPositionSampler: (sampler: PositionSampler) => () => void;

  // ─── File streaming ────────────────────────────────────────────────────────
  /**
   * Sends the host's file to the room, and receives it for everyone else. A
   * stable object with its own store (subscribe / getSnapshot) rather than
   * reactive state here: transfer progress moves several times a second, and
   * only the player showing it should re-render for that.
   */
  fileShare: FileShareManager;
}

/** Reads live playback position straight from the player. Null if unavailable. */
export type PositionSampler = () => { currentTime: number; playing: boolean } | null;

const RoomContext = createContext<RoomContextValue | null>(null);

export function useRoom(): RoomContextValue {
  const ctx = useContext(RoomContext);
  if (!ctx) throw new Error('useRoom must be used within RoomProvider');
  return ctx;
}

interface RoomProviderProps {
  children: React.ReactNode;
  roomCode?: string;
  isHost?: boolean;
  /**
   * Identity to run as, instead of this tab's own.
   *
   * Only the sidebar docked into a streaming page passes this. It is a frame on
   * a third-party origin, so Chrome partitions its storage and it cannot read
   * the sessionStorage identity the room tab holds - without being handed one it
   * would walk into the room as a stranger, alongside the person it *is*.
   */
  identityOverride?: SessionIdentity | null;
  /**
   * A call to walk back into as soon as the room is live, with the camera and
   * mic it was left on.
   *
   * Only the docked sidebar passes it, and only when the room tab handed a call
   * over: media cannot move between documents, so the call has to be closed in
   * the tab and opened again in the frame. Doing that by hand - watching your
   * own tile disappear and hunting for "Join call" in a panel that just
   * appeared - is the seam this closes.
   */
  resumeCall?: JoinPreferences | null;
  /**
   * Flipped to true, during render, by whoever is about to unmount this
   * provider because the docked sidebar has taken the room over.
   *
   * A handover is not a departure. The sidebar runs under this document's own
   * userId, so by the time this unmounts the seat it is about to tidy up after
   * belongs to somebody who is still in the room - and quite possibly already
   * on the call. Announcing a goodbye on it, or writing `inCall: false` to it,
   * is this tab telling the room that the person in the sidebar has left. A
   * ref rather than a prop value because the only place left to act on it is
   * the unmount cleanup below, which runs after that render.
   */
  handoffRef?: React.RefObject<boolean>;
}

/** How often the host broadcasts its position, in ms. */
const HEARTBEAT_INTERVAL_MS = 2000;
/**
 * How long the host role is held open after the host drops out of presence.
 * Long enough to cover a page reload, short enough that a host who actually
 * closed the tab doesn't leave the room leaderless for long.
 */
const HOST_REJOIN_GRACE_MS = 10000;
/**
 * The events the host-only lock gates. Play/pause is what the lock is for, but
 * seeking and rate changes move the room just as hard - leaving them open would
 * make the lock trivially bypassable by scrubbing instead of pausing.
 */
const CONTROL_EVENTS: ReadonlySet<SyncEventType> = new Set([
  'PLAY',
  'PAUSE',
  'SEEK',
  'PLAYBACK_SPEED',
]);

/** A host handover: who was given the role, how recently, and with what lock. */
export interface HostGrant {
  userId: string;
  seq: number;
  hostOnly: boolean;
}

/**
 * Who is host, as a pure function of its inputs, so every client (the ones that
 * watched the transfer and the ones that joined afterwards) reaches the same
 * answer.
 *
 * A transfer beats join order: whoever carries the highest seq holds the role.
 * With no transfers in play, the common case, every seq is 0 and this is just
 * "earliest joinedAt", the roster being sorted that way already.
 *
 * Grants arrive by two routes and both are consulted. The roster carries them
 * durably, which is what a late joiner and a reloaded tab read, but presence
 * takes a moment to come back around. `heard` is the same grant taken straight
 * off the wire, so the room flips the instant the transfer is announced instead
 * of on the next presence sync.
 */
function electHost(roster: PresenceUser[], heard: HostGrant | null): string | null {
  if (roster.length === 0) return null;
  let bestId: string | null = null;
  let bestSeq = 0;
  for (const user of roster) {
    const seq = user.hostSeq ?? 0;
    if (seq <= 0) continue;
    // userId tiebreak keeps the outcome deterministic if two grants ever collide.
    if (seq > bestSeq || (seq === bestSeq && bestId !== null && user.userId < bestId)) {
      bestId = user.userId;
      bestSeq = seq;
    }
  }
  // Only honour a heard grant while its recipient is actually in the room, or a
  // handover to someone who then left would leave the room without a host.
  if (heard && heard.seq > bestSeq && roster.some((u) => u.userId === heard.userId)) {
    bestId = heard.userId;
  }
  return bestId ?? roster[0].userId;
}
/**
 * Why the call has no local media, in words. A denied prompt and an insecure
 * origin look identical from the call's side but need opposite advice - only
 * one of them can be fixed from browser settings.
 */
const CALL_MEDIA_TOAST: Record<CallMediaError, string> = {
  denied:
    "Camera/mic access was denied - you can see and hear everyone, but they can't see or hear you. " +
    'Allow access in your browser, then turn your camera on.',
  insecure:
    'Camera and mic need a secure connection - this page is on plain http, so the browser will never ' +
    'offer a permission prompt. Open the room over https (or on localhost) to be seen and heard.',
  unavailable:
    "No camera or mic was found - you can see and hear everyone, but they can't see or hear you.",
};

/**
 * What the call is told when the room's own channel is down.
 *
 * A call is *negotiated over* the room channel: the hello, the offers, the
 * answers and every ICE candidate travel on it as broadcasts. With the channel
 * broken those messages go nowhere and nothing reports it, so joining used to
 * open the camera, publish into the void, and leave the joiner alone in a call
 * of one with a spinner and no reason for it. Both messages below say the same
 * thing the connection dot in the header does, at the moment it actually costs
 * someone something.
 *
 * Supabase reconnects on its own, so this is a wait rather than a dead end.
 */
const ROOM_OFFLINE_JOIN_TOAST =
  "Can't join the call - the room connection is down. It reconnects on its own; try again in a moment.";
const ROOM_OFFLINE_IN_CALL_TOAST =
  'Room connection lost - nobody new can reach your call until it is back.';
const ROOM_RECOVERED_IN_CALL_TOAST = 'Room connection is back.';
/** One id for both, so recovery replaces the warning instead of stacking under it. */
const ROOM_CONNECTION_TOAST_ID = 'room-connection';

/** How long a reaction stays on screen - must match the float-up animation. */
const REACTION_LIFETIME_MS = 4000;
/** Ceiling on simultaneous floating emoji, so a spam burst can't bury the tiles. */
const MAX_LIVE_REACTIONS = 30;

/** Drift (seconds) beyond which a viewer is considered out of sync. */
const DRIFT_DESYNC_THRESHOLD = 1.5;
/**
 * How long a player report may be aged forward. The extension reports once a
 * second, so a report older than this means reports have *stopped*, not that
 * one is late - and the commonest reason is an ad break, during which the
 * extension goes quiet on purpose (the element is on the ad's timeline).
 */
const REPORT_FRESH_MS = 2500;

/**
 * How long after a play/pause/seek the host trusts that event over what its
 * player reports. Covers one extension report period (1s) plus slack: the
 * report sitting in lastPlayerReport when a viewer's PAUSE lands was taken
 * before the pause, and heartbeating it said "playing" to the whole room - which
 * resumed everyone for a beat right after they paused.
 */
const CONTROL_HOLD_MS = 1500;

/**
 * How long after a play/pause/seek a viewer ignores host heartbeats. One sent
 * by the host before the event reached it can arrive after the event, and
 * applying it undid the event: a pause briefly resumed, a seek was dragged back.
 * Network transit is all it has to cover - the host side is CONTROL_HOLD_MS.
 */
const CONTROL_SETTLE_MS = 1000;

/**
 * How long a client that has just (re)joined waits for the room to say where
 * playback is before it concludes nobody knows. The host publishes nothing
 * until then: a reloaded host heartbeating its empty new page is what reset
 * every viewer to 0:00, paused, and made the room forget its video.
 */
const STATE_ADOPT_TIMEOUT_MS = 1500;
/**
 * Upper bound on a viewer's random delay before answering a STATE_REQUEST, so
 * a full room answers once rather than all at the same moment. The host, the
 * best source there is, answers without waiting.
 */
const STATE_REPLY_JITTER_MS = 300;
/**
 * How close (seconds) a host's own player must come to the room's clock, in
 * the same play state, before it is trusted to drive the room again.
 */
const FOLLOW_CONVERGED_S = 1;

/** Where the host's last known playback is kept, per room, across a reload. */
const PLAYBACK_SNAPSHOT_PREFIX = 'syncflix_playback:';

/**
 * The room's playback as a running clock: where it was at `at`, and whether
 * it has been moving since.
 */
interface RoomClock {
  currentTime: number;
  playing: boolean;
  rate: number;
  at: number;
}

/** A RoomClock read at this instant. */
function clockTime(clock: RoomClock): number {
  if (!clock.playing) return clock.currentTime;
  return clock.currentTime + ((Date.now() - clock.at) / 1000) * (clock.rate || 1);
}

/** The local playback state as a running clock, from when it was last updated. */
function clockFromPlayback(pb: PlaybackState): RoomClock {
  const at = Date.parse(pb.lastUpdated);
  return {
    currentTime: pb.currentTime,
    playing: pb.playing,
    rate: pb.playbackRate,
    at: Number.isFinite(at) ? at : Date.now(),
  };
}

/**
 * Everything a newcomer needs to pick the room up mid-stream. Sent in answer
 * to STATE_REQUEST, and the same shape is what the host keeps in
 * sessionStorage for the case where nobody is left to ask.
 */
interface RoomSnapshot {
  videoId: string | null;
  videoUrl: string | null;
  platform: string | null;
  currentTime: number;
  playing: boolean;
  rate: number;
  duration: number;
}

/** Validates a snapshot off the wire or out of storage. Both are untrusted. */
function readSnapshot(raw: unknown): RoomSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  if (typeof s.currentTime !== 'number' || !Number.isFinite(s.currentTime)) return null;
  const str = (value: unknown) => (typeof value === 'string' && value ? value : null);
  return {
    videoId: str(s.videoId),
    videoUrl: str(s.videoUrl),
    platform: str(s.platform),
    currentTime: Math.max(0, s.currentTime),
    playing: s.playing === true,
    rate: typeof s.rate === 'number' && s.rate > 0 ? s.rate : 1,
    duration: typeof s.duration === 'number' && s.duration > 0 ? s.duration : 0,
  };
}

function loadPlaybackSnapshot(roomCode: string): RoomSnapshot | null {
  try {
    const raw = sessionStorage.getItem(PLAYBACK_SNAPSHOT_PREFIX + roomCode);
    return raw ? readSnapshot(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** null forgets it - the room has no video any more, so there is nothing to resume. */
function savePlaybackSnapshot(roomCode: string, snapshot: RoomSnapshot | null): void {
  try {
    const key = PLAYBACK_SNAPSHOT_PREFIX + roomCode;
    if (snapshot?.videoId) sessionStorage.setItem(key, JSON.stringify(snapshot));
    else sessionStorage.removeItem(key);
  } catch {
    // Storage blocked or full: a reload alone in the room starts over, as before.
  }
}

/** A timestamped position report from whichever player is local. */
interface PlayerReport {
  currentTime: number;
  playing: boolean;
  at: number;
}

/**
 * Age a timestamped player report forward to now, so the host broadcasts where
 * its video *is* rather than where it was when the report arrived. Both clocks
 * involved are this machine's, so no cross-device clock skew enters here.
 *
 * A report that has stopped arriving is not extrapolated. Running the host's
 * clock on through its ad break had every viewer racing ahead of a host who
 * wasn't moving, then snapping back when the ad ended. Instead the room holds
 * at the host's last real position, paused - viewers wait out the ad with them,
 * and the first report after it resumes everyone together.
 */
function agedPlayerReport(
  report: PlayerReport | null,
  rate: number
): { currentTime: number; playing: boolean } | null {
  if (!report) return null;
  const age = Date.now() - report.at;
  if (age > REPORT_FRESH_MS) return { currentTime: report.currentTime, playing: false };
  if (!report.playing) return { currentTime: report.currentTime, playing: false };
  return { currentTime: report.currentTime + (age / 1000) * (rate || 1), playing: true };
}

/** A play/pause/seek/speed change, as last applied here. See CONTROL_HOLD_MS. */
interface ControlMark {
  /** Where the event put the video, or null if it said nothing about position. */
  currentTime: number | null;
  /** Whether the event left it playing, or null if it said nothing about that. */
  playing: boolean | null;
  at: number;
}

/** Reads a playback rate off a PLAYBACK_SPEED payload, under either key in use. */
function readRate(payload: Record<string, unknown>): number | undefined {
  const rate = typeof payload.rate === 'number' ? payload.rate : payload.playbackRate;
  return typeof rate === 'number' && rate > 0 ? rate : undefined;
}

const INITIAL_PLAYBACK: PlaybackState = {
  playing: false,
  status: 'idle',
  currentTime: 0,
  duration: 0,
  playbackRate: 1.0,
  platform: null,
  lastUpdated: new Date().toISOString(),
  updatedBy: '',
};

const INITIAL_SYNC: SyncState = {
  status: 'unknown',
  latencyMs: 0,
  drift: 0,
  lastChecked: new Date().toISOString(),
};

// Starts 'disconnected' (= not installed). The bridge flips this to 'waiting'
// on EXTENSION_HELLO, then to 'connected' once a video tab attaches. Keeping the
// initial state as 'waiting' made a missing extension indistinguishable from an
// installed one with no video open.
const INITIAL_EXTENSION: ExtensionState = {
  status: 'disconnected',
  platform: null,
  version: null,
  videoId: null,
  videoUrl: null,
  sidebarAvailable: false,
  sidebarActive: false,
};

const INITIAL_HOST_VIDEO: HostVideo = { videoId: null, videoUrl: null };

const INITIAL_IN_PAGE: InPagePlayerState = {
  active: false,
  videoId: null,
  videoUrl: null,
  source: 'youtube',
};

// Monotonic id source for event-log entries and chat messages. The previous
// ids were derived from list length, which repeats once the log is capped -
// duplicate React keys made entries render unreliably.
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${++seq}`;

/**
 * A chat id every client in the room agrees on.
 *
 * Reactions and replies address a message by id across the wire, so a purely
 * local counter won't do: the same message would be "msg-4" here and "msg-9"
 * there. Namespacing the counter by the sender's userId makes it unique room-wide
 * without a server to hand out ids.
 */
/**
 * Sets this document's message ids apart from every other document's under the
 * same userId. The counter restarts at 1 on every page load, and the docked
 * sidebar shares the room tab's userId outright, so `userId:seq` alone repeated:
 * a reload's first message took the id of the one before it, and a reaction or
 * delete aimed at either landed on both.
 */
const DOCUMENT_NONCE = Math.random().toString(36).slice(2, 8);
const nextMessageId = (userId: string) => `${userId}:${DOCUMENT_NONCE}:${++seq}`;

/** How much of the original a reply quotes. Enough to recognise, not to re-read. */
const REPLY_PREVIEW_LENGTH = 120;

/** Validates the reply quote off the wire. It's untrusted, like every payload. */
function readReplyRef(raw: unknown): ChatReplyRef | null {
  if (!raw || typeof raw !== 'object') return null;
  const ref = raw as Record<string, unknown>;
  if (typeof ref.id !== 'string' || typeof ref.message !== 'string') return null;
  return {
    id: ref.id,
    userId: typeof ref.userId === 'string' ? ref.userId : '',
    username: typeof ref.username === 'string' ? ref.username : '',
    message: ref.message.slice(0, REPLY_PREVIEW_LENGTH),
  };
}

/**
 * Applies one person's reaction to one message.
 *
 * `active` is the resulting state rather than a toggle, so re-applying an event
 * is a no-op, which matters because our own reaction is rendered optimistically
 * and then arrives again on the channel's self-echo.
 */
function withReaction(
  messages: ChatMessage[],
  messageId: string,
  emoji: string,
  userId: string,
  active: boolean
): ChatMessage[] {
  let changed = false;
  const next = messages.map((msg) => {
    if (msg.id !== messageId) return msg;
    const users = msg.reactions?.[emoji] ?? [];
    if (users.includes(userId) === active) return msg;
    changed = true;
    const reactions = { ...(msg.reactions ?? {}) };
    if (active) {
      reactions[emoji] = [...users, userId];
    } else {
      const remaining = users.filter((id) => id !== userId);
      if (remaining.length) reactions[emoji] = remaining;
      else delete reactions[emoji];
    }
    return { ...msg, reactions };
  });
  // Reactions land on messages that may have scrolled out of a late joiner's
  // (nonexistent) history, so return the same array and nothing re-renders.
  return changed ? next : messages;
}

/**
 * Turns a message into a tombstone, on behalf of `byUserId`.
 *
 * Only the author may do this. Reactions and the mention list go with the text:
 * leaving them would keep a withdrawn message pinging someone and carrying a
 * tally of responses to words nobody can read any more.
 */
function withDeletion(messages: ChatMessage[], messageId: string, byUserId: string): ChatMessage[] {
  let changed = false;
  const next = messages.map((msg) => {
    if (msg.id !== messageId || msg.userId !== byUserId || msg.deleted) return msg;
    changed = true;
    return {
      ...msg,
      deleted: true,
      message: '',
      reactions: {},
      mentions: [],
      image: null,
      poll: null,
    };
  });
  return changed ? next : messages;
}

export function RoomProvider({
  children,
  roomCode,
  isHost = false,
  identityOverride = null,
  resumeCall = null,
  handoffRef,
}: RoomProviderProps) {
  const code = roomCode ?? '------';

  // Anonymous identity for this tab. Role prefers what Create/Join stored;
  // falls back to the URL-derived isHost hint. An override (the docked sidebar)
  // wins outright - it is continuing someone's existing seat, not taking a new one.
  // claimSessionIdentity rather than the stored identity as-is: a duplicated
  // tab arrives holding a copy of this tab's sessionStorage, and must not walk
  // into the room on the same seat. See utils/session.
  const identity = useMemo(
    () => identityOverride ?? claimSessionIdentity(isHost ? 'host' : 'viewer'),
    [identityOverride, isHost]
  );
  const role: UserRole = identity.role;

  // Keep the claim on our seat fresh while we hold it, and give it up the
  // moment this document goes - before the one replacing it on a reload looks.
  // The sidebar runs on someone else's claim (and in partitioned storage that
  // could not see it anyway), so it neither holds nor checks one.
  useEffect(() => {
    if (identityOverride) return;
    const userId = identity.userId;
    let live = true;
    refreshIdentityClaim(userId);
    // A worker tick, so the claim survives a hidden tab's throttled timers.
    const ticker = createBackgroundTicker(1000, () => {
      if (live) refreshIdentityClaim(userId);
    });
    const onPageHide = () => {
      // `live` stops a tick that lands between pagehide and unload from
      // re-writing the claim, which would make our own reload look like a copy.
      live = false;
      releaseIdentityClaim(userId);
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return; // restored from the back/forward cache
      live = true;
      refreshIdentityClaim(userId);
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      live = false;
      ticker.stop();
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      releaseIdentityClaim(userId);
    };
  }, [identity.userId, identityOverride]);

  const [room] = useState<Room>({
    id: `room:${code}`,
    code,
    createdAt: new Date().toISOString(),
    hostId: role === 'host' ? identity.userId : '',
    status: 'active',
  });

  // Raw presence roster, joinedAt-sorted. Roles are applied by the election
  // below (`roster`) rather than trusted from what each client tracks.
  const [presenceUsers, setPresenceUsers] = useState<PresenceUser[]>([]);
  const [playbackState, setPlaybackState] = useState<PlaybackState>(INITIAL_PLAYBACK);
  const [syncState, setSyncState] = useState<SyncState>(INITIAL_SYNC);
  const [extensionState, setExtensionState] = useState<ExtensionState>(INITIAL_EXTENSION);
  const [hostVideo, setHostVideo] = useState<HostVideo>(INITIAL_HOST_VIDEO);
  const [inPagePlayer, setInPagePlayer] = useState<InPagePlayerState>(INITIAL_IN_PAGE);
  const [connectionStatus, setConnectionStatus] =
    useState<RoomContextState['connectionStatus']>('connecting');
  const [events, setEvents] = useState<SyncEvent[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [videoCallState, setVideoCallState] = useState<VideoCallState>({
    inCall: false,
    cameraOn: false,
    micOn: false,
    hasMediaPermission: null,
    mediaError: null,
    screenSharing: false,
    canScreenShare: false,
    screenShareBlocked: null,
    canSwitchCamera: false,
    cameraFacing: 'user',
    mediaEpoch: 0,
    peers: {},
  });
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const callManagerRef = useRef<CallManager | null>(null);
  // One per provider, alive across channel rebuilds. See RoomContextValue.fileShare.
  const [fileShare] = useState<FileShareManager>(createFileShareManager);

  // ─── Call view state ───────────────────────────────────────────────────────
  // All three are this client's own view of the call and deliberately never
  // leave it: pinning someone, or silencing them, is a decision about your own
  // screen and speakers, not something to impose on the room.
  const [pinnedUserId, setPinnedUserId] = useState<string | null>(null);
  const [mutedUserIds, setMutedUserIds] = useState<string[]>([]);
  const [userVolumes, setUserVolumes] = useState<Record<string, number>>({});
  const [callReactions, setCallReactions] = useState<CallReaction[]>([]);

  // ─── Host election ─────────────────────────────────────────────────────────
  // The host is derived from presence, not from the URL: see electHost() above
  // for the rule (a hostSeq grant, else earliest joinedAt).
  // joinedAt is pinned per room in sessionStorage, so reloading the page keeps
  // the host at the front of the roster instead of sending them to the back.
  // (The url/session role is only a display hint until presence first syncs -
  // trusting it allowed anyone pasting the host's URL to become a second host,
  // and two heartbeating hosts yank each other's playback around.)
  //
  // A reload still drops the host out of presence for a second or two. Rather
  // than promote a viewer for that blink and demote them again, the role is
  // held open for HOST_REJOIN_GRACE_MS. Election stays a pure function of the
  // roster - the grace only delays it - so every client agrees on the outcome.
  const [hostId, setHostId] = useState<string | null>(null);
  const hostGoneAt = useRef<number | null>(null);
  // The latest handover heard on the wire. Every client applies it on arrival,
  // so nobody waits for a presence round trip to see the role move.
  const [heardGrant, setHeardGrant] = useState<HostGrant | null>(null);

  useEffect(() => {
    const elected = electHost(presenceUsers, heardGrant);
    if (elected === null) return; // presence hasn't synced yet

    // Either nobody held the role, or the current holder is still connected -
    // in which case the roster order (not the grace timer) decides.
    if (hostId === null || presenceUsers.some((u) => u.userId === hostId)) {
      hostGoneAt.current = null;
      setHostId(elected);
      return;
    }

    // The host vanished. Hold their seat until the grace window runs out.
    const goneAt = hostGoneAt.current ?? Date.now();
    hostGoneAt.current = goneAt;
    const remaining = HOST_REJOIN_GRACE_MS - (Date.now() - goneAt);
    if (remaining <= 0) {
      hostGoneAt.current = null;
      setHostId(elected);
      return;
    }
    const timer = setTimeout(() => {
      hostGoneAt.current = null;
      setHostId(elected);
    }, remaining);
    return () => clearTimeout(timer);
  }, [presenceUsers, hostId, heardGrant]);

  const amHost = hostId !== null ? hostId === identity.userId : role === 'host';

  // ─── Host-only playback lock ───────────────────────────────────────────────
  // Replicated through the host's own presence entry, so a viewer who joins
  // halfway through learns the room is locked without anyone re-announcing it.
  const [hostOnlyControl, setHostOnlyState] = useState(false);
  useEffect(() => {
    if (hostId === null) return;
    const host = presenceUsers.find((u) => u.userId === hostId);
    // Host mid-reload: hold the last known value rather than briefly unlocking.
    if (!host) return;
    // Until a fresh host's presence carries their grant, the announcement is the
    // better source: their entry still holds whatever they ran as a viewer, and
    // reading it would blink the lock off mid-handover.
    const stale =
      heardGrant !== null && heardGrant.userId === hostId && (host.hostSeq ?? 0) < heardGrant.seq;
    setHostOnlyState(stale ? heardGrant.hostOnly : host.hostOnly === true);
  }, [presenceUsers, hostId, heardGrant]);

  // Displayed roles follow the election, not what each client claims. During
  // the grace window the absent host isn't in the roster, so nobody is badged.
  const roster = useMemo<PresenceUser[]>(
    () =>
      presenceUsers.map((u) => ({
        ...u,
        role: u.userId === hostId ? 'host' : ('viewer' as UserRole),
      })),
    [presenceUsers, hostId]
  );

  const channelRef = useRef<RealtimeChannel | null>(null);
  // Latest local playback time, so the host can heartbeat without stale closures.
  const playbackRef = useRef<PlaybackState>(INITIAL_PLAYBACK);
  playbackRef.current = playbackState;
  // Refs mirroring state the channel handlers need (they're bound once per
  // channel and would otherwise close over stale values).
  const hostIdRef = useRef<string | null>(null);
  hostIdRef.current = hostId;
  const amHostRef = useRef(false);
  amHostRef.current = amHost;
  const hostOnlyRef = useRef(false);
  hostOnlyRef.current = hostOnlyControl;
  const presenceRef = useRef<PresenceUser[]>([]);
  presenceRef.current = presenceUsers;
  const connectionRef = useRef<RoomContextState['connectionStatus']>('connecting');
  connectionRef.current = connectionStatus;
  const extensionRef = useRef<ExtensionState>(INITIAL_EXTENSION);
  extensionRef.current = extensionState;
  const inPageRef = useRef<InPagePlayerState>(INITIAL_IN_PAGE);
  inPageRef.current = inPagePlayer;
  const hostVideoRef = useRef<HostVideo>(INITIAL_HOST_VIDEO);
  hostVideoRef.current = hostVideo;

  /**
   * The room's clock, while the host's own player is not the one to read it
   * from - and the fix for a host reload resetting the whole room.
   *
   * Set whenever the host holds the room's video without a player on it that
   * has caught up: just after a reload (adopted from the room, or from
   * sessionStorage when alone), with the player closed, or with a player
   * freshly opened on it and still sitting at 0:00. While set, the heartbeat
   * runs off this instead of the player, and the host's player is steered onto
   * it exactly as a viewer's is. Cleared the moment that player has caught up,
   * or the host does something deliberate.
   */
  const followRef = useRef<RoomClock | null>(null);
  /**
   * Whether this client has heard where the room's playback is - or waited long
   * enough to conclude there is nothing to hear. The heartbeat waits for it.
   */
  const [roomStateKnown, setRoomStateKnown] = useState(false);
  // Read by toggleReaction to work out whether we're adding or removing, without
  // deciding that inside a state updater (which React may run more than once).
  const chatMessagesRef = useRef<ChatMessage[]>([]);
  chatMessagesRef.current = chatMessages;
  /** Read by channel handlers, which are bound long before the hook below runs. */
  const chatExtrasRef = useRef<ChatExtras | null>(null);

  /**
   * Whether a playback control event from `senderId` may move this room.
   * Locked rooms honour the host only; before presence syncs (hostId null) we
   * can't tell who the host is, so nothing is gated.
   */
  const controlAllowed = useCallback(
    (senderId: string) =>
      !hostOnlyRef.current || hostIdRef.current === null || senderId === hostIdRef.current,
    []
  );

  // Subscribers to remote sync events - currently just the in-page player.
  // A ref-held Set rather than state: handlers register during the player's
  // effect and must not re-run the channel subscription that feeds them.
  const remoteSyncHandlers = useRef<Set<RemoteSyncHandler>>(new Set());
  const subscribeRemoteSync = useCallback((handler: RemoteSyncHandler) => {
    remoteSyncHandlers.current.add(handler);
    return () => {
      remoteSyncHandlers.current.delete(handler);
    };
  }, []);

  // Lets the heartbeat read the in-page player's position at send time rather
  // than reusing the once-a-second React state, which is up to a full tick old
  // by the time it goes out - a systematic bias big enough that viewers were
  // getting corrected backwards on a loop.
  const positionSampler = useRef<PositionSampler | null>(null);
  const registerPositionSampler = useCallback((sampler: PositionSampler) => {
    positionSampler.current = sampler;
    return () => {
      if (positionSampler.current === sampler) positionSampler.current = null;
    };
  }, []);

  // The extension can't be sampled synchronously - it pushes a position once a
  // second from another tab. Timestamping each report lets the heartbeat age it
  // forward instead of broadcasting a position up to a full second old, which
  // had every viewer being corrected backwards on every tick.
  const lastPlayerReport = useRef<PlayerReport | null>(null);

  // The last play/pause/seek/speed change applied here, sent or received. The
  // host's heartbeat defers to it for CONTROL_HOLD_MS; a viewer ignores the
  // host's heartbeat for CONTROL_SETTLE_MS after it.
  const lastControl = useRef<ControlMark | null>(null);
  const noteControl = useCallback((type: SyncEventType, payload: Record<string, unknown>) => {
    const num = (value: unknown) => (typeof value === 'number' ? value : null);
    lastControl.current = {
      currentTime: type === 'SEEK' ? num(payload.to) : num(payload.currentTime),
      playing: type === 'PLAY' ? true : type === 'PAUSE' ? false : null,
      at: Date.now(),
    };
  }, []);

  /**
   * Our own best estimate of where the local video is right now, for measuring
   * drift against the host. The state mirror is up to a report period stale;
   * comparing against it read a perfectly synced viewer as up to a second
   * behind, and showed "syncing" on a room that wasn't drifting at all.
   *
   * Null when no player here is on the room's video - not mounted, not ready
   * yet, or holding something else. Falling back to the state mirror then
   * compared the host's position with a copy of itself, and a late joiner
   * staring at a black, unstarted player was told it was "In Sync".
   */
  const sampleLocalPlayer = useCallback((): { currentTime: number; playing: boolean } | null => {
    const roomVideo = hostVideoRef.current.videoId;
    // No room video, nothing to measure against.
    if (!roomVideo) return null;
    const inPage = inPageRef.current;
    if (inPage.active) {
      if (inPage.videoId !== roomVideo) return null;
      return positionSampler.current?.() ?? null;
    }
    const ext = extensionRef.current;
    if (ext.status !== 'connected') return null;
    if (ext.videoId && ext.videoId !== roomVideo) return null;
    return agedPlayerReport(lastPlayerReport.current, playbackRef.current.playbackRate);
  }, []);

  /**
   * Where the room is right now, as this client best knows it. What the host
   * heartbeats, and what anyone answers a STATE_REQUEST with.
   */
  const sampleRoomPosition = useCallback((): { currentTime: number; playing: boolean } => {
    const follow = followRef.current;
    if (follow) return { currentTime: clockTime(follow), playing: follow.playing };
    const pb = playbackRef.current;
    // Prefer a position sampled right now over the throttled state mirror.
    const live = sampleLocalPlayer();
    let currentTime = live?.currentTime ?? pb.currentTime;
    let playing = live?.playing ?? pb.playing;

    // Just after a play/pause/seek, the event is the better source: the
    // player's own reading may predate it. See CONTROL_HOLD_MS.
    const control = lastControl.current;
    const sinceControl = control ? Date.now() - control.at : Infinity;
    if (control && sinceControl < CONTROL_HOLD_MS) {
      if (control.playing !== null) playing = control.playing;
      if (control.currentTime !== null) {
        currentTime =
          control.currentTime + (playing ? (sinceControl / 1000) * (pb.playbackRate || 1) : 0);
      }
    }
    return { currentTime, playing };
  }, [sampleLocalPlayer]);

  /** The room as a snapshot, for a newcomer or for sessionStorage. */
  const snapshotRoom = useCallback((): RoomSnapshot => {
    const pb = playbackRef.current;
    const video = hostVideoRef.current;
    return {
      ...sampleRoomPosition(),
      videoId: video.videoId,
      videoUrl: video.videoUrl,
      platform: pb.platform,
      rate: followRef.current?.rate ?? pb.playbackRate,
      duration: pb.duration,
    };
  }, [sampleRoomPosition]);

  // Hand a remote event to whichever player owns playback here. Both paths are
  // offered every event: at most one of them is ever mounted, and each applies
  // its own video-identity check before acting.
  const deliverRemote = useCallback((event: SyncEventType, payload: Record<string, unknown>) => {
    // Forward to the extension only when the event was recorded on the same
    // video our player tab is showing. Applying another video's timeline is
    // what caused e.g. "their video ended → ours seeked to 0:00".
    const remoteVid = typeof payload.videoId === 'string' ? payload.videoId : null;
    const localVid = extensionRef.current.videoId;
    if (!remoteVid || !localVid || remoteVid === localVid) sendSyncEventToExtension(event, payload);
    remoteSyncHandlers.current.forEach((handler) => handler(event, payload));
  }, []);

  // The highest host grant this client has ever seen, present or not. A new
  // grant must outrank them all: counting only who is in the room right now
  // let a transfer reuse the seq of a host who had dropped out, and when that
  // host came back the tie went to whichever userId sorted first.
  const maxSeenHostSeq = useRef(getRoomHostSeq(code));
  useEffect(() => {
    presenceUsers.forEach((u) => {
      if ((u.hostSeq ?? 0) > maxSeenHostSeq.current) maxSeenHostSeq.current = u.hostSeq ?? 0;
    });
  }, [presenceUsers]);

  // True when our player tab is on a different video than the host's.
  const videoMismatch =
    !amHost &&
    hostVideo.videoId !== null &&
    extensionState.videoId !== null &&
    hostVideo.videoId !== extensionState.videoId;
  const mismatchRef = useRef(false);
  mismatchRef.current = videoMismatch;

  const currentUser = useMemo<PresenceUser | null>(
    () =>
      roster.find((u) => u.userId === identity.userId) ?? {
        userId: identity.userId,
        username: identity.username,
        role: amHost ? 'host' : 'viewer',
        connected: connectionStatus === 'connected',
        joinedAt: room.createdAt,
        lastSeen: new Date().toISOString(),
      },
    [roster, identity.userId, identity.username, amHost, connectionStatus, room.createdAt]
  );

  // Append to the event log (newest first, capped).
  const logEvent = useCallback(
    (type: SyncEventType, userId: string, username: string, payload: Record<string, unknown>) => {
      setEvents((prev) =>
        [
          {
            id: nextId('evt'),
            type,
            userId,
            username,
            payload,
            timestamp: new Date().toISOString(),
          },
          ...prev,
        ].slice(0, 50)
      );
    },
    []
  );

  // Being in a room means chat and reactions are moments away, so the Apple
  // emoji pack is pulled down now, in the background, rather than on the tap
  // that first needs it. See emojiAssets.
  useEffect(() => {
    warmEmojiAssets();
  }, []);

  // ─── Establish the live channel ────────────────────────────────────────────
  useEffect(() => {
    if (code === '------') return; // no valid room code

    let channel: RealtimeChannel;
    try {
      channel = createRealtimeChannel(code, {
        userId: identity.userId,
        username: identity.username,
        role,
      });
    } catch (err) {
      // Most likely: placeholder/missing Supabase credentials. Surface one
      // actionable message instead of letting the client retry a dead host.
      // warn (not error) so the Next.js dev overlay doesn't flag it as an issue.
      console.warn('[SyncFlix] Realtime unavailable:', err instanceof Error ? err.message : err);
      setConnectionStatus('error');
      return;
    }
    channelRef.current = channel;

    const callManager = createCallManager(channel, identity.userId);
    callManagerRef.current = callManager;
    fileShare.attach(channel, identity.userId);

    // A denied camera/mic no longer keeps you out of the call - you join
    // receive-only and can still see and hear everyone - so warn once on the
    // transition into the call rather than reporting it as a failure to join.
    let warnedAboutMedia = false;
    const unsubLocalCallState = callManager.onLocalStateChange((state) => {
      if (state.inCall && state.mediaError && !warnedAboutMedia) {
        warnedAboutMedia = true;
        toast.error(CALL_MEDIA_TOAST[state.mediaError]);
      }
      if (!state.inCall) warnedAboutMedia = false;
      setVideoCallState((prev) => ({ ...prev, ...state }));
    });
    const unsubRemoteStream = callManager.onRemoteStream((userId, stream) => {
      setRemoteStreams((prev) => {
        if (!stream) {
          if (!(userId in prev)) return prev;
          const next = { ...prev };
          delete next[userId];
          return next;
        }
        return { ...prev, [userId]: stream };
      });
    });
    const unsubPeerStatus = callManager.onPeerStatusChange((userId, status) => {
      setVideoCallState((prev) => {
        const peers = { ...prev.peers };
        if (status === 'closed') delete peers[userId];
        else peers[userId] = status;
        return { ...prev, peers };
      });
    });
    const unsubBandwidthSafeguard = callManager.onBandwidthSafeguard(() => {
      toast.info(
        "Camera's off to save bandwidth in this larger call - turn it on manually if you'd like."
      );
    });

    // ─── Picking the room up on arrival ──────────────────────────────────────
    // Asked once, on the first join: a reconnect later on still has its player
    // and its state, and is better placed to answer than to ask.
    let askedRoomState = false;
    let stateRequestId: string | null = null;
    let adoptTimer: ReturnType<typeof setTimeout> | null = null;
    /** Requests some other member has already answered, so we need not. */
    const answeredRequests = new Set<string>();

    const adoptRoomState = (snapshot: RoomSnapshot | null) => {
      if (adoptTimer !== null) clearTimeout(adoptTimer);
      adoptTimer = null;
      stateRequestId = null;
      if (snapshot?.videoId) {
        setHostVideo({ videoId: snapshot.videoId, videoUrl: snapshot.videoUrl });
        setPlaybackState((prev) => ({
          ...prev,
          currentTime: snapshot.currentTime,
          playing: snapshot.playing,
          status: snapshot.playing ? 'playing' : 'paused',
          playbackRate: snapshot.rate,
          duration: snapshot.duration,
          platform: snapshot.platform ?? prev.platform,
          lastUpdated: new Date().toISOString(),
        }));
        // Only acted on if we turn out to be the host - see followRef.
        followRef.current = {
          currentTime: snapshot.currentTime,
          playing: snapshot.playing,
          rate: snapshot.rate,
          at: Date.now(),
        };
      }
      setRoomStateKnown(true);
    };

    const requestRoomState = () => {
      askedRoomState = true;
      stateRequestId = `${identity.userId}:${Date.now().toString(36)}`;
      channel.broadcast('STATE_REQUEST', { reqId: stateRequestId });
      adoptTimer = setTimeout(() => {
        // Nobody answered: we are alone, or nobody here knows of a video. A
        // host reloading on their own resumes where this tab last had it.
        adoptRoomState(loadPlaybackSnapshot(code));
      }, STATE_ADOPT_TIMEOUT_MS);
    };

    channel.onStatusChange((status) => {
      setConnectionStatus(status);
      if (status === 'connected' && !askedRoomState) requestRoomState();
    });

    channel.onPresenceChange((incoming) => {
      // Stored raw - the election effect above decides who wears the crown.
      setPresenceUsers(incoming);
    });

    // Apply an incoming playback state from a peer (host-authoritative).
    const applyPlayback = (patch: Partial<PlaybackState>, updatedBy: string) => {
      setPlaybackState((prev) => ({
        ...prev,
        ...patch,
        lastUpdated: new Date().toISOString(),
        updatedBy,
      }));
    };

    /**
     * Fold a play/pause/seek/speed change into the room clock the host is
     * following, if it is following one. The host's own deliberate action
     * ends the follow instead: it is the host taking the room back, from
     * wherever their player now is.
     */
    const steerFollow = (type: SyncEventType, payload: Record<string, unknown>, userId: string) => {
      const follow = followRef.current;
      if (!follow || !amHostRef.current) return;
      if (userId === identity.userId) {
        followRef.current = null;
        return;
      }
      const num = (value: unknown) => (typeof value === 'number' ? value : null);
      const at = type === 'SEEK' ? num(payload.to) : num(payload.currentTime);
      followRef.current = {
        currentTime: at ?? clockTime(follow),
        playing: type === 'PLAY' ? true : type === 'PAUSE' ? false : follow.playing,
        rate: type === 'PLAYBACK_SPEED' ? (readRate(payload) ?? follow.rate) : follow.rate,
        at: Date.now(),
      };
    };

    // Track which video the host is on, learned from their stamped events.
    const noteHostVideo = (
      userId: string,
      payload: Record<string, unknown>,
      fromHeartbeat = false
    ) => {
      if (userId !== hostIdRef.current || userId === identity.userId) return;
      const videoId = typeof payload.videoId === 'string' ? payload.videoId : null;
      const videoUrl = typeof payload.videoUrl === 'string' ? payload.videoUrl : null;
      // Only the heartbeat states the host's video outright: it is stamped from
      // whichever player the host is running, null meaning "none". A null there
      // is news (the host pressed "Change video", or closed their player) and
      // must clear what viewers hold, or they stay on the old video for good.
      // A control event's null stamp can just mean its sender's extension
      // hasn't identified the video yet, so it says nothing either way.
      if (!videoId && !videoUrl && !fromHeartbeat) return;
      setHostVideo((prev) =>
        prev.videoId === videoId && prev.videoUrl === videoUrl ? prev : { videoId, videoUrl }
      );
    };

    channel.subscribe('PLAY', (payload, userId, username) => {
      if (!controlAllowed(userId)) return;
      noteControl('PLAY', payload);
      steerFollow('PLAY', payload, userId);
      applyPlayback(
        {
          playing: true,
          status: 'playing',
          currentTime: typeof payload.currentTime === 'number' ? payload.currentTime : undefined,
          platform: (payload.platform as string | null) ?? undefined,
        },
        userId
      );
      noteHostVideo(userId, payload);
      if (userId !== identity.userId) deliverRemote('PLAY', payload);
      logEvent('PLAY', userId, username, payload);
    });

    channel.subscribe('PAUSE', (payload, userId, username) => {
      if (!controlAllowed(userId)) return;
      noteControl('PAUSE', payload);
      steerFollow('PAUSE', payload, userId);
      applyPlayback(
        {
          playing: false,
          status: 'paused',
          currentTime: typeof payload.currentTime === 'number' ? payload.currentTime : undefined,
        },
        userId
      );
      noteHostVideo(userId, payload);
      if (userId !== identity.userId) deliverRemote('PAUSE', payload);
      logEvent('PAUSE', userId, username, payload);
    });

    channel.subscribe('SEEK', (payload, userId, username) => {
      if (!controlAllowed(userId)) return;
      noteControl('SEEK', payload);
      steerFollow('SEEK', payload, userId);
      applyPlayback(
        { currentTime: typeof payload.to === 'number' ? payload.to : undefined },
        userId
      );
      noteHostVideo(userId, payload);
      if (userId !== identity.userId) deliverRemote('SEEK', payload);
      logEvent('SEEK', userId, username, payload);
    });

    channel.subscribe('PLAYBACK_SPEED', (payload, userId, username) => {
      if (!controlAllowed(userId)) return;
      noteControl('PLAYBACK_SPEED', payload);
      steerFollow('PLAYBACK_SPEED', payload, userId);
      applyPlayback({ playbackRate: readRate(payload) }, userId);
      noteHostVideo(userId, payload);
      if (userId !== identity.userId) deliverRemote('PLAYBACK_SPEED', payload);
      logEvent('PLAYBACK_SPEED', userId, username, payload);
    });

    channel.subscribe('PLATFORM_CHANGED', (payload, userId, username) => {
      applyPlayback({ platform: (payload.platform as string | null) ?? null }, userId);
      logEvent('PLATFORM_CHANGED', userId, username, payload);
    });

    // Position heartbeat from the host: viewers snap to it and measure drift.
    channel.subscribe('POSITION_UPDATE', (payload, userId) => {
      if (userId === identity.userId) return; // ignore our own heartbeat echo
      // Only the elected host's heartbeat is authoritative - a stale tab that
      // still believes it's host must not fight over our playback.
      if (hostIdRef.current !== null && userId !== hostIdRef.current) return;
      noteHostVideo(userId, payload, true);
      const hostTime = typeof payload.currentTime === 'number' ? payload.currentTime : null;
      const hostPlaying = Boolean(payload.playing);
      if (hostTime === null) return;

      // Sent before the host had heard of a play/pause/seek we have just
      // applied, and would undo it. The next one is two seconds away.
      const control = lastControl.current;
      if (control && Date.now() - control.at < CONTROL_SETTLE_MS) return;

      // The heartbeat is the only thing that tells a late joiner the room's
      // speed: PLAYBACK_SPEED is sent once, when it changes. Re-delivered as
      // that event so each player applies it the way it already knows how.
      const hostRate = readRate(payload);
      if (hostRate !== undefined && hostRate !== playbackRef.current.playbackRate) {
        applyPlayback({ playbackRate: hostRate }, userId);
        deliverRemote('PLAYBACK_SPEED', { ...payload, rate: hostRate });
      }
      const hostDuration =
        typeof payload.duration === 'number' && payload.duration > 0 ? payload.duration : 0;

      // Measured against where our video is now, not the state mirror - and
      // before the correction below moves it, or every reading would be ~0.
      // A heartbeat naming no video says the room has none - whatever our
      // player still holds, this render, is no longer the room's.
      const local = typeof payload.videoId === 'string' ? sampleLocalPlayer() : null;
      const drift = local ? parseFloat((local.currentTime - hostTime).toFixed(2)) : 0;

      // Let the extension's sync engine correct the real video against the host.
      deliverRemote('POSITION_UPDATE', payload);

      setPlaybackState((prev) => {
        // Only hard-correct when drift is meaningful; small drift is tolerated.
        // With no player of our own, the host's clock is the only one there is.
        const shouldCorrect = !local || Math.abs(drift) > DRIFT_DESYNC_THRESHOLD;
        return {
          ...prev,
          playing: hostPlaying,
          status: hostPlaying ? 'playing' : 'paused',
          currentTime: shouldCorrect ? hostTime : prev.currentTime,
          // Our own player knows its length better; this is for when we have none.
          duration: prev.duration > 0 ? prev.duration : hostDuration,
          lastUpdated: new Date().toISOString(),
          updatedBy: userId,
        };
      });

      setSyncState((prev) => {
        let status: SyncState['status'];
        if (!local) {
          // Nothing here is playing the room's video, so there is nothing to
          // be in or out of sync - not "In Sync" at 0ms.
          status = 'unknown';
        } else if (Math.abs(drift) > DRIFT_DESYNC_THRESHOLD) {
          status = 'desynced';
        } else if (Math.abs(drift) > 0.4 || local.playing !== hostPlaying) {
          // Right position, wrong state: a player still starting (or refused
          // autoplay) is not in sync with a room that is playing.
          status = 'syncing';
        } else {
          status = 'synced';
        }
        return { ...prev, status, drift, lastChecked: new Date().toISOString() };
      });
    });

    // Someone (re)joining wants to know where the room is. Anyone who knows the
    // room's video may answer - the host at once, everyone else after a short
    // random wait, and not at all once somebody has. A host who reloaded is
    // exactly the member who knows least, so the answer cannot be left to them.
    channel.subscribe('STATE_REQUEST', (payload, userId) => {
      if (userId === identity.userId) return;
      const reqId = typeof payload.reqId === 'string' ? payload.reqId : '';
      if (!reqId) return;
      const answer = () => {
        if (answeredRequests.has(reqId) || !hostVideoRef.current.videoId) return;
        answeredRequests.add(reqId);
        channelRef.current?.broadcast('ROOM_STATE', { ...snapshotRoom(), reqId, to: userId });
      };
      if (amHostRef.current) answer();
      else window.setTimeout(answer, Math.random() * STATE_REPLY_JITTER_MS);
    });

    channel.subscribe('ROOM_STATE', (payload) => {
      const reqId = typeof payload.reqId === 'string' ? payload.reqId : '';
      if (reqId) answeredRequests.add(reqId);
      if (payload.to !== identity.userId || reqId !== stateRequestId) return;
      // The first answer wins; they all describe the same room.
      const snapshot = readSnapshot(payload);
      if (snapshot?.videoId) adoptRoomState(snapshot);
    });

    // The host handing the role to someone else. Only the recipient acts on it:
    // they publish the grant into their own presence and every client - this one
    // included - re-elects from the roster it produces.
    channel.subscribe('HOST_TRANSFER', (payload, userId, username) => {
      // Only the sitting host may give the role away.
      if (hostIdRef.current !== null && userId !== hostIdRef.current) return;
      const to = typeof payload.to === 'string' ? payload.to : null;
      const seq = typeof payload.seq === 'number' ? payload.seq : 0;
      if (!to || seq <= 0) return;
      if (seq > maxSeenHostSeq.current) maxSeenHostSeq.current = seq;

      const lock = payload.hostOnly === true;
      // Applied by everyone the moment it lands, so the role visibly moves on
      // both screens without waiting for presence to make its round trip.
      setHeardGrant((prev) =>
        prev && prev.seq >= seq ? prev : { userId: to, seq, hostOnly: lock }
      );

      if (to === identity.userId) {
        setRoomHostSeq(code, seq);
        // Carry the outgoing host's lock over, so the handover doesn't silently
        // unlock a room that was locked a second ago.
        setRoomHostOnly(code, lock);
        channelRef.current?.updatePresence({ hostSeq: seq, hostOnly: lock });
        toast(hostPromotionMessage(), {
          icon: crownIcon(),
          duration: 6000,
          // Same card as every other toast, picked out in the host colour.
          style: { border: '1px solid var(--status-host)' },
        });
      } else {
        const name = typeof payload.toUsername === 'string' ? payload.toUsername : 'Someone else';
        toast(`${name} is the host now`, { icon: crownIcon() });
      }
      logEvent('HOST_TRANSFER', userId, username, payload);
    });

    // Chat.
    channel.subscribe('JOIN_ROOM', (payload, userId, username) => {
      logEvent('JOIN_ROOM', userId, username, payload);
    });

    channel.subscribe('CHAT_MESSAGE', (payload, userId, username) => {
      // Our own message was already rendered optimistically in sendChatMessage;
      // the channel echoes it back (self:true), so skip it here to avoid a dupe.
      if (userId === identity.userId) return;
      const text = typeof payload.message === 'string' ? payload.message.slice(0, 2000) : '';
      const image = readImageRef(payload.image);
      const pollOptions = readPollOptions(payload.poll);
      // A picture can stand on its own; anything else needs words.
      if (!text && !image) return;
      // Fall back to a local id for anything sent by an older client that
      // predates shared ids. Reactions won't find it, but it still renders.
      const id = typeof payload.id === 'string' && payload.id ? payload.id : nextId('msg');
      const replyTo = readReplyRef(payload.replyTo);
      const mentions = Array.isArray(payload.mentions)
        ? payload.mentions.filter((m): m is string => typeof m === 'string')
        : [];
      setChatMessages((prev) => [
        ...prev,
        {
          id,
          userId,
          username,
          message: text,
          timestamp: new Date().toISOString(),
          replyTo,
          mentions,
          reactions: {},
          image,
          poll: pollOptions ? { options: pollOptions, votes: {} } : null,
        },
      ]);
      // Asked for straight away rather than when the bubble scrolls into view:
      // the sender is certain to be here now, and may not be later.
      if (image) chatExtrasRef.current?.media.fetch(image, userId);
    });

    channel.subscribe('CHAT_REACTION', (payload, userId) => {
      const messageId = typeof payload.messageId === 'string' ? payload.messageId : '';
      const emoji = typeof payload.emoji === 'string' ? payload.emoji : '';
      if (!messageId || !emoji) return;
      // Our own reaction is applied optimistically and this echo re-applies it;
      // withReaction is written so that lands on exactly the same state.
      setChatMessages((prev) =>
        withReaction(prev, messageId, emoji, userId, payload.active === true)
      );
    });

    // Reactions are fire-and-forget: they exist for the few seconds they spend
    // floating up the tiles and are never stored, so there is nothing to
    // reconcile and a missed one simply didn't happen.
    channel.subscribe('CALL_REACTION', (payload, userId, username) => {
      const emoji = typeof payload.emoji === 'string' ? payload.emoji : '';
      if (!emoji) return;
      const reaction: CallReaction = {
        id: nextId('rx'),
        userId,
        username,
        emoji,
        // Spread horizontally so a burst of reactions fans out instead of
        // stacking into one column.
        offset: 8 + Math.random() * 84,
      };
      setCallReactions((prev) => [...prev, reaction].slice(-MAX_LIVE_REACTIONS));
      window.setTimeout(
        () => setCallReactions((prev) => prev.filter((r) => r.id !== reaction.id)),
        REACTION_LIFETIME_MS
      );
    });

    channel.subscribe('CHAT_DELETE', (payload, userId) => {
      const messageId = typeof payload.messageId === 'string' ? payload.messageId : '';
      if (!messageId) return;
      // withDeletion checks authorship against `userId`, so a forged event
      // naming someone else's message does nothing.
      const target = chatMessagesRef.current.find((m) => m.id === messageId);
      if (target?.image && target.userId === userId) {
        chatExtrasRef.current?.media.forget(target.image.id);
      }
      setChatMessages((prev) => withDeletion(prev, messageId, userId));
    });

    channel.connect();

    return () => {
      if (adoptTimer !== null) clearTimeout(adoptTimer);
      unsubLocalCallState();
      unsubRemoteStream();
      unsubPeerStatus();
      unsubBandwidthSafeguard();
      // Handing the room to the sidebar rather than leaving it: the seat stays
      // occupied by the same person, so it must be let go of in silence. See
      // RoomProviderProps.handoffRef and RealtimeChannel.releasePresence.
      // Reading the ref *at cleanup time* is the entire point: the render that
      // set it is the one that unmounted us, so the stale-ref lint is exactly
      // backwards here.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      const handedOff = handoffRef?.current === true;
      if (handedOff) channel.releasePresence();
      callManager.destroy({ silent: handedOff });
      callManagerRef.current = null;
      fileShare.detach();
      channel.disconnect();
      channelRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  // Keep the call manager's peer list in step with who's actually in the call,
  // as learned from presence (inCall flag) - same roster UsersPanel reads.
  useEffect(() => {
    const inCallIds = presenceUsers.filter((u) => u.inCall).map((u) => u.userId);
    callManagerRef.current?.syncPeers(inCallIds);
  }, [presenceUsers]);

  /**
   * Leave the call when this document is being torn down for good.
   *
   * The docked sidebar is why this exists. It is an iframe, and closing the
   * panel removes it outright - there is no navigation, no click inside it to
   * hang up on, and React unmount effects don't run on a frame that has been
   * detached. The connections die anyway, but silently: everyone else is left
   * holding a peer for someone who is no longer there, staring at the last
   * frame of them until a watchdog eventually rebuilds it. Sending the goodbye
   * here turns that into an ordinary departure.
   *
   * `persisted` is the guard that keeps this from firing on a page merely being
   * put away - a backgrounded tab going into the back/forward cache can be
   * restored with its call intact, and hanging up on it would be wrong.
   */
  useEffect(() => {
    const onPageHide = (event: PageTransitionEvent) => {
      if (event.persisted) return;
      callManagerRef.current?.leave();
    };
    window.addEventListener('pagehide', onPageHide);
    return () => window.removeEventListener('pagehide', onPageHide);
  }, []);

  // ─── Walking back into a handed-over call ──────────────────────────────────
  // Guarded by a ref rather than by the call state: this must fire exactly once
  // per mount, so hanging up in the sidebar afterwards is final and doesn't
  // simply put us straight back on the call.
  const resumedCall = useRef(false);
  useEffect(() => {
    if (!resumeCall || resumedCall.current) return;
    if (connectionStatus !== 'connected') return;
    resumedCall.current = true;
    void callManagerRef.current?.join(resumeCall);
  }, [resumeCall, connectionStatus]);

  // ─── The room going quiet underneath a live call ───────────────────────────
  // Losing the channel mid-call leaves the peers already negotiated alone -
  // those are direct connections and carry on - but nothing new can be set up
  // over it, so from that moment anyone arriving is invisible to us and we to
  // them. Said once while it lasts, and taken back in place when it returns.
  const warnedRoomOffline = useRef(false);
  useEffect(() => {
    if (!videoCallState.inCall) {
      // Hanging up during the outage: the warning is about a call that is over.
      if (warnedRoomOffline.current) {
        warnedRoomOffline.current = false;
        toast.dismiss(ROOM_CONNECTION_TOAST_ID);
      }
      return;
    }
    if (connectionStatus !== 'connected') {
      if (warnedRoomOffline.current) return;
      warnedRoomOffline.current = true;
      // Held open rather than timed out: this describes a condition that is
      // still true, and dismissing itself would say it had passed.
      toast.error(ROOM_OFFLINE_IN_CALL_TOAST, {
        id: ROOM_CONNECTION_TOAST_ID,
        duration: Infinity,
      });
      return;
    }
    if (!warnedRoomOffline.current) return;
    warnedRoomOffline.current = false;
    toast.success(ROOM_RECOVERED_IN_CALL_TOAST, { id: ROOM_CONNECTION_TOAST_ID });
  }, [videoCallState.inCall, connectionStatus]);

  // A pin on someone who has left the call would otherwise hold the whole
  // speaker view open around an empty tile.
  useEffect(() => {
    if (!pinnedUserId) return;
    const stillOnCall = presenceUsers.some((u) => u.userId === pinnedUserId && u.inCall);
    if (!stillOnCall) setPinnedUserId(null);
  }, [presenceUsers, pinnedUserId]);

  // Leaving the call ourselves drops the view state with it, so rejoining
  // doesn't restore a pin or a mute list from a different conversation.
  useEffect(() => {
    if (videoCallState.inCall) return;
    setPinnedUserId(null);
    setMutedUserIds([]);
    setUserVolumes({});
    setCallReactions([]);
  }, [videoCallState.inCall]);

  // ─── Extension bridge ────────────────────────────────────────────────────────
  // Detects the browser extension and exchanges playback events with it.
  // Harmless no-op when the extension isn't installed (pings go unanswered).
  useEffect(() => {
    const disconnect = connectExtensionBridge({
      onStateChange: (state) => {
        setExtensionState(state);
        if (state.platform) {
          setPlaybackState((prev) =>
            prev.platform === state.platform ? prev : { ...prev, platform: state.platform }
          );
        }
      },
      onPlayerEvent: (event, payload) => {
        // While our player tab is on a different video than the host, its
        // events describe content the room isn't watching - neither our local
        // room display nor the other participants should receive them.
        if (mismatchRef.current) return;
        if (event === 'POSITION_UPDATE') {
          // Real player position from our own video tab - update local state
          // only; the host's heartbeat interval broadcasts it to the room.
          const t = payload.currentTime;
          const playing = Boolean(payload.playing);
          if (typeof t === 'number') {
            lastPlayerReport.current = { currentTime: t, playing, at: Date.now() };
          }
          // Newer extensions report the element's length; older ones never did,
          // which is what left the panel reading "--:--" for every video.
          const reportedDuration =
            typeof payload.duration === 'number' && payload.duration > 0 ? payload.duration : 0;
          // A host still catching its tab up to the room shows the room's
          // clock, not the tab's - see followRef.
          if (followRef.current && amHostRef.current) {
            if (reportedDuration) {
              setPlaybackState((prev) =>
                prev.duration === reportedDuration ? prev : { ...prev, duration: reportedDuration }
              );
            }
            return;
          }
          setPlaybackState((prev) => {
            const currentTime = typeof t === 'number' ? t : prev.currentTime;
            const status = playing ? 'playing' : 'paused';
            const duration = reportedDuration || prev.duration;
            // Paused, this report repeats itself every second - see
            // reportInPagePosition for why the same object goes back.
            if (
              prev.currentTime === currentTime &&
              prev.playing === playing &&
              prev.status === status &&
              prev.duration === duration &&
              prev.updatedBy === identity.userId
            ) {
              return prev;
            }
            return {
              ...prev,
              currentTime,
              playing,
              status,
              duration,
              lastUpdated: new Date().toISOString(),
              updatedBy: identity.userId,
            };
          });
          return;
        }
        // Local user action on the video (PLAY/PAUSE/SEEK/PLAYBACK_SPEED):
        // broadcast to the room. The channel echoes it back (self: true) and
        // the subscription handlers update local state from the echo. Goes
        // through broadcastEvent so a locked room drops a viewer's actions here
        // - their own tab still plays, it just stops moving everyone else.
        broadcastEvent(event, payload);
      },
    });
    return disconnect;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ─── Host video bookkeeping ─────────────────────────────────────────────────
  // When we are the host, our own player defines the room's video - while it is
  // holding one. A host whose player holds nothing (closed, switched source, or
  // not yet rebuilt after a reload) leaves the room on the video it is on and
  // follows the room's clock until a player is back on it: see followRef. Only
  // clearRoomVideo takes the room off its video. Treating "no player" as "no
  // video" is what made a host's F5 wipe the video off every screen.
  // (Viewers learn it from the stamped heartbeat instead.)
  useEffect(() => {
    if (!amHost) {
      // Adopted on arrival in case we were the host. We are not.
      if (hostId !== null) followRef.current = null;
      return;
    }
    // The in-page player, when active, is the authority on what the host is
    // watching; an extension tab only once it has identified its video.
    const source = inPagePlayer.active
      ? inPagePlayer
      : extensionState.status === 'connected' && extensionState.videoId
        ? extensionState
        : null;
    if (!source?.videoId) {
      if (hostVideo.videoId && !followRef.current) {
        followRef.current = clockFromPlayback(playbackRef.current);
      }
      return;
    }
    if (source.videoId === hostVideo.videoId) {
      // Same video, perhaps a different link to it (a timestamp, a playlist).
      if (source.videoUrl && source.videoUrl !== hostVideo.videoUrl) {
        setHostVideo({ videoId: source.videoId, videoUrl: source.videoUrl });
      }
      return;
    }
    // Our player moved to another video: it is the authority on that one from
    // its first frame, with no room clock to catch up to.
    followRef.current = null;
    setHostVideo({ videoId: source.videoId, videoUrl: source.videoUrl });
  }, [amHost, hostId, extensionState, inPagePlayer, hostVideo]);

  // A new video starts with an unknown length. Every duration source keeps the
  // last one it had when it hears none, so without this the previous video's
  // length stayed on the panel until the new one reported its own.
  const lastRoomVideo = useRef<string | null>(null);
  useEffect(() => {
    const previous = lastRoomVideo.current;
    lastRoomVideo.current = hostVideo.videoId;
    if (previous === null || previous === hostVideo.videoId) return;
    setPlaybackState((prev) => (prev.duration ? { ...prev, duration: 0 } : prev));
  }, [hostVideo.videoId]);

  // A file on offer outlives the player that picked it - closing the player,
  // or flipping it to the YouTube source, leaves the room watching the file and
  // the file still going out to everyone. What ends the offer is the room
  // moving off it: a YouTube link loaded in its place, or the video removed.
  // Keyed on the room's video *changing*, so the render in which a newly
  // picked file has been offered but not yet become the room's video is not
  // mistaken for the room leaving it.
  const lastSharedRoomVideo = useRef<string | null>(null);
  useEffect(() => {
    const previous = lastSharedRoomVideo.current;
    lastSharedRoomVideo.current = hostVideo.videoId;
    if (previous === hostVideo.videoId) return;
    const sending = fileShare.getSnapshot().outgoing;
    if (sending && sending.offer.videoId !== hostVideo.videoId) fileShare.stopSeeding();
  }, [hostVideo.videoId, fileShare]);

  // Report the host's video URL down to the extension so its popup can offer
  // an "Open video" link. Re-sent on every extension state message - the MV3
  // worker forgets it when suspended, and this keeps it re-taught for free.
  useEffect(() => {
    if (extensionState.status === 'disconnected') return; // no bridge to talk to
    sendHostVideoToExtension(hostVideo.videoUrl);
  }, [hostVideo.videoUrl, extensionState]);

  // Teach the extension who we are and which room we're in, so it can dock the
  // sidebar into a streaming tab on its own - including from the streaming page
  // itself, hours later, with this tab long since closed. Re-sent alongside the
  // host video for the same reason: a suspended worker forgets both.
  useEffect(() => {
    if (extensionState.status === 'disconnected') return;
    sendRoomInfoToExtension({
      code,
      userId: identity.userId,
      username: identity.username,
      role,
    });
  }, [code, identity.userId, identity.username, role, extensionState]);

  // ─── Host position heartbeat ────────────────────────────────────────────────
  // Runs on the *elected* host (derived from presence), not the URL role. The
  // heartbeat is stamped with the room's video identity so viewers on another
  // video can refuse it and show a "watch the same video" link instead.
  useEffect(() => {
    // hostId === null means presence hasn't synced yet - during that window
    // amHost falls back to the URL role hint, which must never be enough to
    // start heartbeating (anyone can paste a &role=host URL). Nor does anything
    // go out before we know where the room is: see STATE_ADOPT_TIMEOUT_MS.
    if (hostId === null || !amHost || connectionStatus !== 'connected' || !roomStateKnown) return;
    // Deliberately not setInterval: the host is watching in another tab, which
    // leaves this one hidden, and a hidden page's timers are cut to roughly one
    // wake-up a minute. The room's position updates - what every viewer's drift
    // correction is fed by - would go out once a minute instead of every two
    // seconds, so the room quietly drifted apart for as long as nobody looked
    // at it. See backgroundTicker.
    const ticker = createBackgroundTicker(HEARTBEAT_INTERVAL_MS, () => {
      const pb = playbackRef.current;
      const video = hostVideoRef.current;
      // The player on the room's video, if there is one.
      const local = sampleLocalPlayer();
      const now = new Date().toISOString();

      const follow = followRef.current;
      if (follow) {
        const roomTime = clockTime(follow);
        const caughtUp =
          local !== null &&
          local.playing === follow.playing &&
          Math.abs(local.currentTime - roomTime) < FOLLOW_CONVERGED_S;
        if (caughtUp) {
          // From here on our player drives the room, starting with this beat.
          followRef.current = null;
        } else {
          const payload = {
            currentTime: roomTime,
            playing: follow.playing,
            rate: follow.rate,
            duration: pb.duration > 0 ? pb.duration : undefined,
            videoId: video.videoId,
            videoUrl: video.videoUrl,
          };
          channelRef.current?.broadcast('POSITION_UPDATE', payload);
          // Steer our own player onto the room exactly as a viewer's is
          // steered - which also brings up "Tap to join playback" if the
          // browser will not start it without a gesture.
          if (local) deliverRemote('POSITION_UPDATE', payload);
          setPlaybackState((prev) => ({
            ...prev,
            currentTime: roomTime,
            playing: follow.playing,
            status: follow.playing ? 'playing' : 'paused',
            playbackRate: follow.rate,
            lastUpdated: now,
            updatedBy: identity.userId,
          }));
          setSyncState({
            status: local ? 'syncing' : 'unknown',
            latencyMs: 0,
            drift: local ? parseFloat((local.currentTime - roomTime).toFixed(2)) : 0,
            lastChecked: now,
          });
          savePlaybackSnapshot(code, snapshotRoom());
          return;
        }
      }

      const { currentTime, playing } = sampleRoomPosition();
      channelRef.current?.broadcast('POSITION_UPDATE', {
        currentTime,
        playing,
        // Both for late joiners: speed changes and the file's length are only
        // announced when they happen, and a heartbeat is all a newcomer hears.
        rate: pb.playbackRate,
        duration: pb.duration > 0 ? pb.duration : undefined,
        // The room's video, not the player's: they differ only while no
        // player holds anything, and then the room is still on its video.
        videoId: video.videoId,
        videoUrl: video.videoUrl,
      });
      // The host is the reference everyone else is measured against, so it is
      // in sync by definition - as long as it has a player on the room's video.
      setSyncState({
        status: local && video.videoId ? 'synced' : 'unknown',
        latencyMs: 0,
        drift: 0,
        lastChecked: now,
      });
      savePlaybackSnapshot(code, snapshotRoom());
    });
    return () => ticker.stop();
  }, [
    hostId,
    amHost,
    connectionStatus,
    roomStateKnown,
    code,
    identity.userId,
    sampleLocalPlayer,
    sampleRoomPosition,
    snapshotRoom,
    deliverRemote,
  ]);

  // The last word on where the room was, for a host reloading on their own: a
  // heartbeat is up to two seconds old by the time the page goes.
  const roomStateKnownRef = useRef(false);
  roomStateKnownRef.current = roomStateKnown;
  useEffect(() => {
    const onPageHide = () => {
      // Before adoption there is nothing of ours worth keeping - and writing
      // the empty page over the snapshot is exactly what must not happen.
      if (!amHostRef.current || !roomStateKnownRef.current) return;
      savePlaybackSnapshot(code, snapshotRoom());
    };
    window.addEventListener('pagehide', onPageHide);
    return () => window.removeEventListener('pagehide', onPageHide);
  }, [code, snapshotRoom]);

  // ─── Local playback ticker ──────────────────────────────────────────────────
  // Advances the local clock while playing so the position display moves between
  // discrete events / heartbeats. When the extension is connected, the real
  // player position drives the clock instead (via POSITION_UPDATE reports).
  useEffect(() => {
    if (!playbackState.playing || connectionStatus !== 'connected') return;
    if (extensionState.status === 'connected') return;
    // The in-page player reports its true position every second. Letting this
    // dead-reckoning clock run alongside it would advance currentTime twice per
    // second and corrupt the host's heartbeat at its source.
    if (inPagePlayer.active) return;
    const interval = setInterval(() => {
      setPlaybackState((prev) =>
        prev.playing
          ? {
              ...prev,
              currentTime: prev.currentTime + prev.playbackRate,
              lastUpdated: new Date().toISOString(),
            }
          : prev
      );
    }, 1000);
    return () => clearInterval(interval);
  }, [
    playbackState.playing,
    playbackState.playbackRate,
    connectionStatus,
    extensionState.status,
    inPagePlayer.active,
  ]);

  // The single exit onto the wire for player events, from both the in-page
  // player and the extension bridge - so the host-only lock is enforced in one
  // place rather than once per playback path.
  const broadcastEvent = useCallback(
    (type: SyncEventType, payload: Record<string, unknown>) => {
      if (CONTROL_EVENTS.has(type) && hostOnlyRef.current && !amHostRef.current) return;
      // Marked on the way out as well as on the echo: a host heartbeat already
      // in flight can reach us before our own event comes back around.
      if (CONTROL_EVENTS.has(type)) noteControl(type, payload);
      channelRef.current?.broadcast(type, payload);
    },
    [noteControl]
  );

  // ─── Host controls ──────────────────────────────────────────────────────────

  const transferHost = useCallback(
    (userId: string) => {
      if (!amHostRef.current || userId === identity.userId) return;
      const target = presenceRef.current.find((u) => u.userId === userId);
      if (!target) return;
      // One past the highest grant in the room, so the new host outranks every
      // previous holder no matter whose clock is off by how much.
      const seq =
        presenceRef.current.reduce(
          (max, u) => Math.max(max, u.hostSeq ?? 0),
          maxSeenHostSeq.current
        ) + 1;
      maxSeenHostSeq.current = seq;
      channelRef.current?.broadcast('HOST_TRANSFER', {
        to: userId,
        toUsername: target.username,
        seq,
        hostOnly: hostOnlyRef.current,
      });
    },
    [identity.userId]
  );

  const setHostOnlyControl = useCallback(
    (hostOnly: boolean) => {
      if (!amHostRef.current) return;
      setRoomHostOnly(code, hostOnly);
      setHostOnlyState(hostOnly);
      // Everyone else reads the lock off our presence entry.
      channelRef.current?.updatePresence({ hostOnly });
    },
    [code]
  );

  // ─── Video call plumbing ─────────────────────────────────────────────────────

  const joinCall = useCallback((prefs?: JoinPreferences) => {
    // Refused before a device is touched: signalling rides the room channel, so
    // with it down the join can only end in an empty call - see
    // ROOM_OFFLINE_JOIN_TOAST. The panel's button is disabled for the same
    // reason; this is the guard for anything that doesn't go through it.
    if (connectionRef.current !== 'connected') {
      toast.error(ROOM_OFFLINE_JOIN_TOAST, { id: ROOM_CONNECTION_TOAST_ID });
      return;
    }
    void callManagerRef.current?.join(prefs);
  }, []);

  const leaveCall = useCallback(() => {
    callManagerRef.current?.leave();
  }, []);

  const toggleCamera = useCallback(() => {
    void callManagerRef.current?.toggleCamera();
  }, []);

  const toggleMic = useCallback(() => {
    callManagerRef.current?.toggleMic();
  }, []);

  const switchCamera = useCallback(() => {
    void callManagerRef.current?.switchCamera();
  }, []);

  const toggleScreenShare = useCallback(() => {
    void callManagerRef.current?.toggleScreenShare();
  }, []);

  // While sharing, our own tile should show what everyone else is receiving -
  // the screen - rather than the camera still running behind it.
  const getLocalCallStream = useCallback(
    () =>
      callManagerRef.current?.getScreenStream() ?? callManagerRef.current?.getLocalStream() ?? null,
    []
  );

  const sendCallReaction = useCallback((emoji: string) => {
    // No local echo: the channel is configured with `self: true`, so our own
    // reaction comes back through the subscription like everyone else's.
    channelRef.current?.broadcast('CALL_REACTION', { emoji });
  }, []);

  const togglePinnedUser = useCallback((userId: string) => {
    setPinnedUserId((prev) => (prev === userId ? null : userId));
  }, []);

  const toggleUserMuted = useCallback((userId: string) => {
    setMutedUserIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    );
  }, []);

  const setUserVolume = useCallback((userId: string, volume: number) => {
    const clamped = Math.min(1, Math.max(0, Number.isFinite(volume) ? volume : 1));
    setUserVolumes((prev) => {
      if ((prev[userId] ?? 1) === clamped) return prev;
      const next = { ...prev };
      // Full volume is the absence of a setting, so the map stays small.
      if (clamped === 1) delete next[userId];
      else next[userId] = clamped;
      return next;
    });
  }, []);

  // ─── In-page player plumbing ────────────────────────────────────────────────

  /**
   * Take the room off its video. See RoomContextValue.clearRoomVideo.
   *
   * Tearing a player down no longer stands the clock down by itself: a host
   * without a player is still in a room that is playing, and the ticker
   * advancing the position is exactly right then - it is what the heartbeat
   * runs on until a player is back. Only this, the deliberate "Change video",
   * stops it.
   */
  const clearRoomVideo = useCallback(() => {
    if (!amHostRef.current) return;
    followRef.current = null;
    setHostVideo((prev) => (prev.videoId || prev.videoUrl ? INITIAL_HOST_VIDEO : prev));
    savePlaybackSnapshot(code, null);
    setPlaybackState((prev) => ({
      ...prev,
      playing: false,
      status: 'idle',
      currentTime: 0,
      duration: 0,
      lastUpdated: new Date().toISOString(),
    }));
  }, [code]);

  const setInPageLocal = useCallback((videoId: string | null, title: string | null) => {
    setInPagePlayer((prev) => {
      if (prev.videoId === videoId && prev.source === 'local') return prev;
      return videoId
        ? {
            active: true,
            videoId,
            // A local file has no shareable URL by design - the bytes never
            // leave this machine. Viewers are told what to look for by title
            // instead, which is what the platform label carries.
            videoUrl: null,
            source: 'local' as const,
          }
        : INITIAL_IN_PAGE;
    });
    if (!videoId) return;
    setPlaybackState((prev) => {
      const platform = title ? `Local file - ${title}` : 'Local file';
      return prev.platform === platform ? prev : { ...prev, platform };
    });
  }, []);

  const setInPageVideo = useCallback((videoId: string | null) => {
    setInPagePlayer((prev) => {
      if (prev.videoId === videoId && prev.source === 'youtube') return prev;
      return videoId
        ? {
            active: true,
            videoId,
            videoUrl: youTubeWatchUrl(videoId),
            source: 'youtube' as const,
          }
        : INITIAL_IN_PAGE;
    });
    if (!videoId) return;
    setPlaybackState((prev) =>
      prev.platform === 'YouTube' ? prev : { ...prev, platform: 'YouTube' }
    );
  }, []);

  // Mirrors the extension's POSITION_UPDATE contract exactly: local state only.
  // Broadcasting from here would put every viewer's clock on the wire, and only
  // the host's position is authoritative.
  const reportInPagePosition = useCallback(
    (currentTime: number, playing: boolean, duration?: number) => {
      // A host still steering this player onto the room shows the room's
      // clock, not the player's 0:00 - see followRef. Its length still counts.
      if (followRef.current && amHostRef.current) {
        if (duration && duration > 0) {
          setPlaybackState((prev) => (prev.duration === duration ? prev : { ...prev, duration }));
        }
        return;
      }
      setPlaybackState((prev) => {
        // Keep whatever length we had rather than clobbering it with 0 while
        // the player has yet to learn its own.
        const nextDuration = duration && duration > 0 ? duration : prev.duration;
        const status = playing ? 'playing' : 'paused';
        // A paused player reports the same thing every second. Handing back
        // the same object is what lets React skip re-rendering every consumer.
        if (
          prev.currentTime === currentTime &&
          prev.playing === playing &&
          prev.status === status &&
          prev.duration === nextDuration &&
          prev.updatedBy === identity.userId
        ) {
          return prev;
        }
        return {
          ...prev,
          currentTime,
          playing,
          duration: nextDuration,
          status,
          lastUpdated: new Date().toISOString(),
          updatedBy: identity.userId,
        };
      });
    },
    [identity.userId]
  );

  // ─── BRB holds and SyncFlix AI (see roomFeatures) ─────────────────────────
  const appendChat = useCallback((msg: ChatMessage) => {
    setChatMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
  }, []);
  const getVideo = useCallback(() => {
    const v = hostVideoRef.current;
    const platform = playbackRef.current.platform ?? null;
    const local = platform?.startsWith('Local file - ') ? platform.slice(13) : null;
    return { videoId: v.videoId, videoUrl: v.videoUrl, platform, title: local };
  }, []);
  const features = useRoomFeatures({
    channelRef,
    channelEpoch: channelRef.current,
    selfId: identity.userId,
    selfName: identity.username,
    amHostRef,
    roster,
    sampleRoomPosition,
    broadcastEvent,
    deliverRemote,
    getVideo,
    chatMessagesRef,
    appendChat,
  });
  const chat = useChatExtras({
    channelRef,
    channelEpoch: channelRef.current,
    selfId: identity.userId,
    roster,
    chatMessagesRef,
    setChatMessages,
  });
  chatExtrasRef.current = chat;
  const askAiRef = useRef(features.askAi);
  askAiRef.current = features.askAi;
  const isAiBusy = features.isAiBusy;

  const sendChatMessage = useCallback(
    (message: string, replyTo: ChatReplyRef | null = null, attach?: ChatAttachment) => {
      const trimmed = message.trim();
      const pollOptions = attach?.poll ? readPollOptions(attach.poll) : null;
      if (attach?.poll && !pollOptions) return null;
      if (!trimmed && !attach?.image) return null;
      const id = nextMessageId(identity.userId);
      // The picture shares the message's id: one thing to address, and the
      // viewers' requests for it name something only we could have minted.
      const image: ChatImageRef | null = attach?.image ? { ...attach.image.ref, id } : null;
      if (image && attach?.image) chatExtrasRef.current?.media.add(id, attach.image.blob);
      // Mentions are resolved here, once, against the roster the sender can see,
      // and travel with the message. Re-deriving them on each client would let
      // two people disagree about who was pinged whenever presence lags.
      const mentions = extractMentionIds(trimmed, presenceRef.current);
      // Decided against the history before this message joins it.
      const forAi =
        trimmed !== '' &&
        (addressesAi(trimmed, chatMessagesRef.current, identity.userId, replyTo) ||
          // Typed while the AI is still answering us: part of the same exchange.
          (!replyTo && isAiBusy()));
      const quote: ChatReplyRef | null = replyTo
        ? { ...replyTo, message: replyTo.message.slice(0, REPLY_PREVIEW_LENGTH) }
        : null;

      // Optimistically render our own message, then broadcast.
      setChatMessages((prev) => [
        ...prev,
        {
          id,
          userId: identity.userId,
          username: identity.username,
          message: trimmed,
          timestamp: new Date().toISOString(),
          replyTo: quote,
          mentions,
          reactions: {},
          image,
          poll: pollOptions ? { options: pollOptions, votes: {} } : null,
        },
      ]);
      channelRef.current?.broadcast('CHAT_MESSAGE', {
        id,
        message: trimmed,
        replyTo: quote,
        mentions,
        ...(image ? { image } : {}),
        ...(pollOptions ? { poll: { options: pollOptions } } : {}),
      });
      // The AI reads words; a poll or a bare picture is not a question for it.
      if (forAi && !pollOptions) askAiRef.current(trimmed, id);
      return id;
    },
    [identity.userId, identity.username, isAiBusy]
  );

  const toggleReaction = useCallback(
    (messageId: string, emoji: string) => {
      const target = chatMessagesRef.current.find((msg) => msg.id === messageId);
      if (!target) return;
      const active = !(target.reactions?.[emoji] ?? []).includes(identity.userId);
      setChatMessages((prev) => withReaction(prev, messageId, emoji, identity.userId, active));
      channelRef.current?.broadcast('CHAT_REACTION', { messageId, emoji, active });
    },
    [identity.userId]
  );

  const deleteMessageForMe = useCallback((messageId: string) => {
    setChatMessages((prev) => prev.filter((msg) => msg.id !== messageId));
  }, []);

  const deleteMessageForEveryone = useCallback(
    (messageId: string) => {
      const target = chatMessagesRef.current.find((msg) => msg.id === messageId);
      // Guarded here as well as on receipt, so the button can never put an event
      // on the wire that every recipient would just throw away.
      if (!target || target.userId !== identity.userId || target.deleted) return;
      if (target.image) chatExtrasRef.current?.media.forget(target.image.id);
      setChatMessages((prev) => withDeletion(prev, messageId, identity.userId));
      channelRef.current?.broadcast('CHAT_DELETE', { messageId });
    },
    [identity.userId]
  );

  const copyRoomCode = useCallback(() => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(room.code);
    }
  }, [room.code]);

  const leaveRoom = useCallback(() => {
    // A host walking out on purpose hands the role on rather than leaving the
    // room leaderless for HOST_REJOIN_GRACE_MS - a grace that exists for a
    // reload, which this is not. The heir is whoever election would pick next
    // (the roster is joinedAt-sorted), and the lock travels with the role.
    if (amHostRef.current) {
      const heir = presenceRef.current.find((u) => u.userId !== identity.userId);
      if (heir) transferHost(heir.userId);
    }
    // Stop the extension offering to dock a room we have deliberately left.
    // Only here: a reload or a closed tab is not a goodbye.
    forgetRoomInExtension();
    // Before the channel goes: the goodbye that tells everyone to drop our
    // tile travels on it, and a disconnected channel has nothing to send it
    // with. Without this, leaving mid-call left a frozen tile on every other
    // screen until their watchdogs gave up on a connection nobody was on.
    callManagerRef.current?.leave();
    channelRef.current?.disconnect();
    channelRef.current = null;
    // Deliberate exit, not a reload - drop everything pinned to this room so
    // walking back in later doesn't reclaim host from whoever inherited it.
    clearRoomSession(code);
    savePlaybackSnapshot(code, null);
    if (typeof window !== 'undefined') {
      // replace, not assign: the room just left stays out of history.
      window.location.replace('/');
    }
  }, [code, identity.userId, transferHost]);

  // Memoised so a render of this provider that changed nothing a consumer can
  // see doesn't re-render every one of them. Playback state still moves once a
  // second while a video plays, and everything reading the room moves with it.
  const value = useMemo<RoomContextValue>(
    () => ({
      features,
      chat,
      room,
      currentUser,
      users: roster,
      playbackState,
      syncState,
      extensionState,
      connectionStatus,
      events,
      chatMessages,
      hostVideo,
      videoMismatch,
      inPagePlayer,
      amHost,
      hostId,
      hostOnlyControl,
      sendChatMessage,
      toggleReaction,
      deleteMessageForMe,
      deleteMessageForEveryone,
      copyRoomCode,
      leaveRoom,
      broadcastEvent,
      transferHost,
      setHostOnlyControl,
      videoCallState,
      remoteStreams,
      joinCall,
      leaveCall,
      toggleCamera,
      toggleMic,
      switchCamera,
      toggleScreenShare,
      pinnedUserId,
      togglePinnedUser,
      mutedUserIds,
      toggleUserMuted,
      userVolumes,
      setUserVolume,
      callReactions,
      sendCallReaction,
      getLocalCallStream,
      setInPageVideo,
      setInPageLocal,
      clearRoomVideo,
      reportInPagePosition,
      subscribeRemoteSync,
      registerPositionSampler,
      fileShare,
    }),
    [
      room,
      currentUser,
      roster,
      playbackState,
      syncState,
      extensionState,
      connectionStatus,
      events,
      chatMessages,
      hostVideo,
      videoMismatch,
      inPagePlayer,
      amHost,
      hostId,
      hostOnlyControl,
      sendChatMessage,
      toggleReaction,
      deleteMessageForMe,
      deleteMessageForEveryone,
      copyRoomCode,
      leaveRoom,
      broadcastEvent,
      transferHost,
      setHostOnlyControl,
      videoCallState,
      remoteStreams,
      joinCall,
      leaveCall,
      toggleCamera,
      toggleMic,
      switchCamera,
      toggleScreenShare,
      pinnedUserId,
      togglePinnedUser,
      mutedUserIds,
      toggleUserMuted,
      userVolumes,
      setUserVolume,
      callReactions,
      sendCallReaction,
      getLocalCallStream,
      setInPageVideo,
      setInPageLocal,
      clearRoomVideo,
      reportInPagePosition,
      subscribeRemoteSync,
      registerPositionSampler,
      features,
      chat,
      fileShare,
    ]
  );

  return <RoomContext.Provider value={value}>{children}</RoomContext.Provider>;
}
