/**
 * Core domain types for SyncFlix.
 * All Supabase integration points are marked with // BACKEND: comments.
 */

// ─── User & Presence ────────────────────────────────────────────────────────

export type UserRole = 'host' | 'viewer';

export interface PresenceUser {
  userId: string;
  username: string;
  role: UserRole;
  connected: boolean;
  joinedAt: string; // ISO timestamp
  lastSeen: string; // ISO timestamp
  /**
   * Host-transfer counter. The highest value in the room wins the host role,
   * overriding the joinedAt order. 0/undefined = never handed the role.
   */
  hostSeq?: number;
  /** Host-only playback lock, as published by whoever currently holds the role. */
  hostOnly?: boolean;
  /** True while this user has joined the video call (not just the room). */
  inCall?: boolean;
  cameraOn?: boolean;
  micOn?: boolean;
  /** True while this user is sending their screen instead of their camera. */
  screenSharing?: boolean;
}

// ─── Room ────────────────────────────────────────────────────────────────────

export type RoomStatus = 'active' | 'empty' | 'expired';

export interface Room {
  id: string;
  code: string;
  createdAt: string;
  hostId: string;
  status: RoomStatus;
}

// ─── Playback State ──────────────────────────────────────────────────────────

export type PlaybackStatus = 'playing' | 'paused' | 'buffering' | 'idle';

export interface PlaybackState {
  playing: boolean;
  status: PlaybackStatus;
  currentTime: number; // seconds
  /** Total length in seconds. 0 when unknown - the extension doesn't report it. */
  duration: number;
  playbackRate: number; // 1.0 = normal
  platform: string | null; // "YouTube" | "Netflix" | "Prime Video" | null - provided by extension
  lastUpdated: string; // ISO timestamp
  updatedBy: string; // userId
}

// ─── Sync State ──────────────────────────────────────────────────────────────

export type SyncStatus = 'synced' | 'syncing' | 'desynced' | 'unknown';

export interface SyncState {
  status: SyncStatus;
  latencyMs: number;
  drift: number; // seconds behind/ahead of host
  lastChecked: string;
}

// ─── Extension ───────────────────────────────────────────────────────────────

export type ExtensionStatus = 'connected' | 'disconnected' | 'waiting';

export interface ExtensionState {
  status: ExtensionStatus;
  platform: string | null;
  version: string | null;
  /** Identity of the video open in this machine's player tab (from the extension). */
  videoId: string | null;
  videoUrl: string | null;

  // ─── Docked sidebar ───────────────────────────────────────────────────────
  /** True when a streaming tab is open and able to host the sidebar. */
  sidebarAvailable: boolean;
  /**
   * True while the room is being held by the sidebar docked into a streaming
   * tab. The room tab stands down when it sees this: the sidebar joins as a
   * full participant, so two live surfaces would put one person in the call
   * twice. The sidebar itself ignores it - see `isCompanionSurface`.
   */
  sidebarActive: boolean;
  /**
   * True when the extension is installed but this site has not been allowed in
   * its popup yet, so it can see the room but will not act for it.
   */
  needsApproval?: boolean;
}

/** The video the room host is currently watching, as learned from their events. */
export interface HostVideo {
  videoId: string | null;
  videoUrl: string | null;
}

// ─── In-page player ──────────────────────────────────────────────────────────

/**
 * The extension-free playback path: a YouTube IFrame embedded in the room page.
 * Used on phones and tablets, which cannot install the extension at all, and as
 * a fallback on desktop when it isn't installed.
 *
 * When `active`, this player - not the extension and not the dead-reckoning
 * ticker - owns the local playback clock.
 */
export interface InPagePlayerState {
  /** True once a real player is mounted and holding a video. */
  active: boolean;
  videoId: string | null;
  videoUrl: string | null;
  /**
   * Which in-page surface is mounted.
   *
   * 'youtube' embeds the IFrame API; 'local' drives a plain <video> fed from a
   * file on this machine. They are alternatives, never both at once - the room
   * has one local clock and two players would fight over it.
   */
  source: InPageSource;
}

export type InPageSource = 'youtube' | 'local';

// ─── Local files ─────────────────────────────────────────────────────────────

/**
 * A file the viewer picked off their own disk.
 *
 * The file itself never leaves this machine - SyncFlix syncs clocks, not video
 * (see PROJECT_RULES: content is never stored or redistributed). What goes on
 * the wire is the identity below, so peers can tell whether they are watching
 * the same thing.
 */
export interface LocalMediaFile {
  /** Synthetic, content-derived id. See `localVideoId` in services/localMedia. */
  videoId: string;
  /** Filename with extension stripped, normalised for display. */
  title: string;
  /** Raw filename as picked, for the "is this the right file?" readout. */
  fileName: string;
  /** Bytes on disk. Used for the bitrate readout, not for matching. */
  size: number;
  /** Seconds, from the element's metadata. 0 until it loads. */
  duration: number;
  /** Natural height in px (2160, 1080, …). 0 until metadata loads. */
  height: number;
  /** Natural width in px. 0 until metadata loads. */
  width: number;
  /**
   * The URL backing the element: a blob: URL for a file on this device (revoked
   * when the file is dropped), or a stream URL for one arriving from the host.
   */
  objectUrl: string;
  /**
   * The file itself, when it is on this device. Absent for a stream - which is
   * also how the two are told apart. Kept so the host can send it to the room.
   */
  file?: File;
  /**
   * True once the browser has actually opened the file and reported real
   * dimensions.
   *
   * Established by trying, never predicted from the extension: a container is a
   * separate question from the codecs inside it, and only the browser can
   * answer the second.
   */
  readable: boolean;
}

/**
 * One selectable rendition of the same title.
 *
 * A single file has exactly one, which is why the quality menu stays hidden
 * until a second file for the same title is loaded: offering a menu with one
 * entry would imply a choice that does not exist.
 */
export interface LocalQualityOption {
  /** Identifies the rendition within its group; the LocalMediaFile's videoId. */
  id: string;
  /** Short label: "2160p", "1080p", … derived from height. */
  label: string;
  height: number;
  /** Approximate Mbps, from size / duration. 0 when duration is unknown. */
  bitrateMbps: number;
  file: LocalMediaFile;
}

// ─── Chat ────────────────────────────────────────────────────────────────────

/** Reactions on one message: emoji → the userIds that picked it. */
export type ChatReactions = Record<string, string[]>;

/**
 * The message a reply points at.
 *
 * Snapshotted rather than looked up by id: there is no chat history server, so
 * someone who joined after the original was sent has no way to resolve it, and
 * the quote would render blank for them.
 */
export interface ChatReplyRef {
  id: string;
  userId: string;
  username: string;
  /** Preview of the original text, truncated at send time. */
  message: string;
}

/**
 * A picture in a chat message.
 *
 * Only this description rides the room channel. The picture itself goes
 * browser to browser (see services/chatMedia) and is never uploaded anywhere:
 * each viewer fetches it from the sender by `id`. `thumb` is a few hundred
 * bytes of blurred preview, so the bubble has its final shape and something to
 * show from the moment the message lands.
 */
export interface ChatImageRef {
  id: string;
  /** Pixel size of the picture as sent, for laying the bubble out up front. */
  w: number;
  h: number;
  /** Bytes, as sent. */
  size: number;
  mime: string;
  /** Tiny data: URL preview. */
  thumb: string;
}

/**
 * A quick poll: one question, two to four options, one vote each.
 *
 * `votes` maps a userId to the index of the option they picked. Each vote is
 * its own event carrying the resulting choice (not "toggle"), so applying one
 * twice - the channel echoes our own - lands on the same tally.
 */
export interface ChatPoll {
  options: string[];
  votes: Record<string, number>;
  /** Set once the person who asked has ended it. */
  closed?: boolean;
}

export interface ChatMessage {
  id: string;
  userId: string;
  username: string;
  message: string;
  timestamp: string;
  /** Set when this message was sent as a reply to another one. */
  replyTo?: ChatReplyRef | null;
  /**
   * userIds this message pings, resolved by the sender against the roster they
   * could see. MENTION_EVERYONE ('*') stands in for the whole room.
   */
  mentions?: string[];
  reactions?: ChatReactions;
  /**
   * Set when the sender withdrew this message for everyone. The row stays in
   * place as a tombstone rather than vanishing, so a conversation that was
   * replying to it doesn't silently lose its subject.
   *
   * "Delete for me" is not this: it drops the message from one person's list
   * outright and never leaves the client.
   */
  deleted?: boolean;
  /** A picture sent with (or instead of) the text. See ChatImageRef. */
  image?: ChatImageRef | null;
  /** A poll. `message` then holds the question, so previews and quotes read. */
  poll?: ChatPoll | null;
  /** Written by SyncFlix AI rather than a person. */
  ai?: boolean;
  /** Shown on this client only and never sent (e.g. "AI isn't set up"). */
  localOnly?: boolean;
}

// ─── Event Log ───────────────────────────────────────────────────────────────

export type SyncEventType =
  | 'JOIN_ROOM'
  | 'LEAVE_ROOM'
  | 'PLAY'
  | 'PAUSE'
  | 'SEEK'
  | 'POSITION_UPDATE'
  | 'PLAYBACK_SPEED'
  | 'HEARTBEAT'
  | 'PLATFORM_CHANGED'
  | 'USER_CONNECTED'
  | 'USER_DISCONNECTED'
  | 'CHAT_MESSAGE'
  | 'CHAT_REACTION'
  | 'CHAT_DELETE'
  // "Aarav is typing…" - see context/chatExtras.
  | 'CHAT_TYPING'
  | 'POLL_VOTE'
  | 'POLL_CLOSE'
  // Handshake for fetching a chat picture from its sender - services/chatMedia.
  | 'CHAT_MEDIA_SIGNAL'
  | 'CALL_REACTION'
  // "BRB" holds - see context/roomFeatures.
  | 'PLAYBACK_HOLD'
  | 'PLAYBACK_HOLD_CLEAR'
  | 'HOLD_RESUME'
  | 'AI_MESSAGE'
  | 'HOST_TRANSFER'
  | 'WEBRTC_SIGNAL'
  // Host-to-viewer file streaming - see services/fileShare. FILE_SHARE says
  // what is on offer; FILE_SIGNAL is the handshake for one viewer's connection.
  | 'FILE_SHARE'
  | 'FILE_SIGNAL'
  // A (re)joining client asking the room where playback is, and the answer.
  // What lets a reloaded host pick the room up instead of resetting it.
  | 'STATE_REQUEST'
  | 'ROOM_STATE';

export interface SyncEvent {
  id: string;
  type: SyncEventType;
  userId: string;
  username: string;
  payload: Record<string, unknown>;
  timestamp: string;
}

// ─── Realtime Event Payloads ─────────────────────────────────────────────────

export interface JoinRoomPayload {
  userId: string;
  username: string;
  role: UserRole;
}

export interface LeaveRoomPayload {
  userId: string;
  username: string;
}

export interface PlayPayload {
  currentTime: number;
  platform: string | null;
}

export interface PausePayload {
  currentTime: number;
}

export interface SeekPayload {
  from: number;
  to: number;
}

export interface PositionUpdatePayload {
  currentTime: number;
  playing: boolean;
}

export interface PlaybackSpeedPayload {
  rate: number;
}

export interface HeartbeatPayload {
  currentTime: number;
  timestamp: string;
}

export interface PlatformChangedPayload {
  platform: string;
}

export interface UserConnectedPayload {
  userId: string;
  username: string;
}

export interface UserDisconnectedPayload {
  userId: string;
  username: string;
}

/**
 * A chat message on the wire.
 *
 * The id is minted by the sender and shared by every client, so reactions and
 * replies can address a message across the room. (The pre-reaction chat used a
 * local counter, which named the same message differently on every screen.)
 */
export interface ChatMessagePayload {
  id: string;
  message: string;
  replyTo?: ChatReplyRef | null;
  mentions?: string[];
  image?: ChatImageRef | null;
  /** Options only: a poll always starts with no votes. */
  poll?: { options: string[] } | null;
}

/**
 * One person adding or removing one emoji on one message.
 *
 * `active` carries the resulting state rather than "toggle", so applying the
 * same event twice, which happens because the channel echoes our own sends back
 * on top of the optimistic update, lands on the same result.
 */
export interface ChatReactionPayload {
  messageId: string;
  emoji: string;
  active: boolean;
}

/**
 * The sender withdrawing one of their own messages from the whole room.
 *
 * Recipients honour it only when the sender owns the message, so nobody can
 * delete anyone else's words. "Delete for me" has no payload because it never
 * reaches the wire.
 */
export interface ChatDeletePayload {
  messageId: string;
}

/**
 * The host handing the role to someone else.
 *
 * Only the recipient acts on it: they publish `seq` into their own presence,
 * and every client re-elects from the roster. `seq` is a counter rather than a
 * timestamp so transfers order correctly no matter how far apart the
 * participants' clocks are.
 */
export interface HostTransferPayload {
  to: string; // recipient userId
  toUsername: string; // for the log line, so viewers can name them
  seq: number;
  /** The lock state the outgoing host was running, so it survives the handover. */
  hostOnly: boolean;
}

/**
 * A targeted WebRTC signaling message - every peer ignores signals not addressed
 * to it. `to: '*'` addresses everyone in the room (used by the presence-independent
 * `hello`/`bye` announcements, which would otherwise cost one message per peer).
 *
 * Kinds:
 *   offer/answer → SDP exchange
 *   ice          → a *batch* of ICE candidates (see webrtc.ts: candidates are
 *                  coalesced to stay under the Realtime per-client event rate limit)
 *   hello        → "I'm in the call" - lets peers pair up without waiting on presence
 *   bye          → "I left the call" - tears the connection down immediately
 *   reset        → "drop our connection and rebuild it at generation `gen`"
 */
export interface WebrtcSignalPayload {
  to: string; // recipient userId, or '*' for everyone
  kind: 'offer' | 'answer' | 'ice' | 'hello' | 'bye' | 'reset';
  data: unknown; // RTCSessionDescriptionInit | RTCIceCandidateInit[] | null
  /**
   * Connection generation. Bumped whenever a peer gives up on a stuck connection
   * and rebuilds it, so both sides can discard signals belonging to a dead
   * RTCPeerConnection instead of applying them to the new one.
   */
  gen?: number;
}

// ─── Video Call ────────────────────────────────────────────────────────────

export type PeerConnectionStatus = 'connecting' | 'connected' | 'failed' | 'closed';

/**
 * Why we have no camera/mic. These need telling apart because only one of them
 * is the user's to fix: `denied` is a browser permission prompt, whereas
 * `insecure` is the page being served over plain http - which is what a phone
 * gets when it opens a dev server by LAN IP, and no amount of tapping "allow"
 * will help. `unavailable` covers a device with no working capture hardware.
 */
export type CallMediaError = 'denied' | 'insecure' | 'unavailable';

/**
 * Why this browser cannot capture a screen.
 *
 * `insecure` is the page being served over plain http, where the whole
 * mediaDevices API is absent - a desktop browser that is perfectly capable of
 * sharing a screen, told it can't, which is the confusing one. `unsupported` is
 * the genuine platform limit: no mobile browser implements getDisplayMedia at
 * all, on either Android or iOS, so there is nothing to enable.
 */
export type ScreenShareBlocker = 'insecure' | 'unsupported';

/** One emoji someone threw at the call, as it goes over the wire. */
export interface CallReactionPayload {
  emoji: string;
}

/**
 * A reaction in flight on this client. Deliberately not persisted anywhere -
 * it exists only for the few seconds it spends floating up the tiles, so each
 * client mints its own id rather than the sender naming it.
 */
export interface CallReaction {
  id: string;
  userId: string;
  username: string;
  emoji: string;
  /** Horizontal start, 0-100, so simultaneous reactions don't stack in a line. */
  offset: number;
}

export interface VideoCallState {
  /** True once the local user has called joinCall(). */
  inCall: boolean;
  cameraOn: boolean;
  micOn: boolean;
  /** null = not yet requested, false = user denied it. */
  hasMediaPermission: boolean | null;
  /** Set when we're in the call without local media - see CallMediaError. */
  mediaError: CallMediaError | null;
  /** True while we're sending our screen in place of our camera. */
  screenSharing: boolean;
  /** False where getDisplayMedia doesn't exist - every current mobile browser. */
  canScreenShare: boolean;
  /** Why not, when it can't - the two reasons need different advice. */
  screenShareBlocked: ScreenShareBlocker | null;
  /** True only where the device actually has more than one camera to switch to. */
  canSwitchCamera: boolean;
  /**
   * Which way the camera being captured from points, as the track reports it.
   *
   * The self-view mirrors a front camera, because that is how you expect to see
   * yourself move, and must not mirror a back one - pointed at the world, a
   * mirrored preview reverses every sign and every face in the room. Desktop
   * webcams report no facing and stay 'user'.
   */
  cameraFacing: 'user' | 'environment';
  /**
   * Bumped every time the outgoing video track is replaced - switching camera,
   * starting a share, recovering after the phone was locked.
   *
   * The local MediaStream is mutated in place, so its identity says nothing
   * about what is in it, and a <video> pointed at a stream whose track has been
   * swapped underneath it keeps showing the last frame of the old one. This is
   * what tells a preview to re-attach.
   */
  mediaEpoch: number;
  peers: Record<string, PeerConnectionStatus>;
}

// ─── Room Context State ───────────────────────────────────────────────────────

export interface RoomContextState {
  room: Room | null;
  currentUser: PresenceUser | null;
  users: PresenceUser[];
  playbackState: PlaybackState;
  syncState: SyncState;
  extensionState: ExtensionState;
  /**
   * `connecting` is only ever the first join - it is what the connecting screen
   * waits on. A connection lost later reports `reconnecting`, which keeps the
   * room on screen while it comes back. See services/realtimeService.
   */
  connectionStatus: 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'error';
  events: SyncEvent[];
  chatMessages: ChatMessage[];
  /**
   * The video the room is on, for the "open the same video" link. Viewers learn
   * it from the host's heartbeat; on the host it outlives the player that set
   * it, so closing or reloading the player does not take it off the room.
   */
  hostVideo: HostVideo;
  /** True when our player tab is on a different video than the host. */
  videoMismatch: boolean;
  /** State of the in-page YouTube player (the extension-free path). */
  inPagePlayer: InPagePlayerState;
  /** True when this client is the presence-elected host. */
  amHost: boolean;
  /** userId of the current host, or null until presence first syncs. */
  hostId: string | null;
  /**
   * When true, only the host's play/pause/seek moves the room; viewers control
   * their own player without dragging everyone else along. Off by default.
   */
  hostOnlyControl: boolean;
}
