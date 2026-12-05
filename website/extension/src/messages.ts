/**
 * Message protocol - the single source of truth for every envelope that crosses
 * a context boundary.
 *
 * Two transports:
 *   - window.postMessage  page ⇄ bridge content script (on the SyncFlix site)
 *   - chrome.runtime Port content scripts ⇄ background service worker
 *
 * The page-side mirror of this protocol lives in
 * website/src/services/extensionBridge.ts - keep the two in sync.
 */

// ─── Identity tags on window messages ────────────────────────────────────────
// Both sides listen on the same window, so each direction is tagged to avoid
// handling our own messages.

/** Messages sent BY the page (website) TO the extension. */
export const PAGE_SOURCE = 'syncflix-page';
/** Messages sent BY the extension TO the page. */
export const EXT_SOURCE = 'syncflix-ext';

export const PROTOCOL_VERSION = 1;

// ─── Which sites may drive the extension ─────────────────────────────────────

/**
 * SyncFlix origins the worker trusts outright.
 *
 * The bridge is injected far more widely than this - every *.netlify.app site
 * and every dev-tunnel host, so a room served from a deploy preview or a tunnel
 * works - and anyone at all can put a page on those. Injection is not trust: a
 * bridge on any other origin is held at arm's length (no player events, no
 * video identity, no commands) until the user allows that origin once from the
 * popup. Without this, any page on a free host could drive your player, read
 * what you are watching, and dock itself into your Netflix tab.
 */
export const TRUSTED_SITE_ORIGINS: readonly string[] = [
  'https://syncflix.netlify.app',
  'http://localhost:4028',
];

// ─── Room identity (for the docked sidebar) ─────────────────────────────────

/**
 * Everything the extension needs to open the room in a sidebar on a streaming
 * page, without the room tab being involved - or even still open.
 *
 * The sidebar is an iframe of the site's /companion route, and Chrome
 * partitions storage for a third-party frame, so the frame cannot read the
 * sessionStorage identity its own origin holds in the room tab. Identity
 * therefore travels here, in the URL the extension builds.
 */
export interface RoomInfo {
  code: string;
  userId: string;
  username: string;
  role: 'host' | 'viewer';
  /** Origin of the SyncFlix site the room tab is on - localhost in dev. */
  origin: string;
}

/**
 * The call the room tab was on when it asked to dock, so the sidebar can walk
 * back into it instead of leaving the user to rejoin by hand.
 *
 * Deliberately *not* part of RoomInfo, and deliberately never persisted: it
 * describes one moment, not the room. Kept alongside it, a page navigation on
 * the streaming site - clicking through to the next episode - would re-dock and
 * open a camera hours after the call it belonged to had ended.
 */
export interface CallHandoff {
  /** Whether the camera was on. A resumed call must not switch it on for you. */
  camera: boolean;
  /** Whether the mic was live. Someone who was muted stays muted. */
  mic: boolean;
}

// ─── Sync events ─────────────────────────────────────────────────────────────
// Subset of the website's SyncEventType that the extension produces/consumes.
// Payload shapes match website/src/types/room.ts exactly.

export type SyncEventType = 'PLAY' | 'PAUSE' | 'SEEK' | 'POSITION_UPDATE' | 'PLAYBACK_SPEED';

export interface SyncEventEnvelope {
  event: SyncEventType;
  payload: Record<string, unknown>;
}

// ─── Extension state (reported up to the page) ──────────────────────────────

export interface ExtensionStatePayload {
  /** 'connected' = a platform adapter is attached to a video; 'waiting' = not yet. */
  status: 'connected' | 'waiting';
  platform: string | null;
  version: string;
  /** SyncFlix room tabs currently bridged. Diagnostic only - the popup shows it. */
  roomTabs: number;
  /** Player tabs the worker can route to. 0 means sync events have nowhere to go. */
  playerTabs: number;
  /** Code of the room on offer, for the popup. Null when there is none. */
  roomCode?: string | null;
  /** Identity of the video in the active player tab (null when none attached). */
  videoId: string | null;
  videoUrl: string | null;
  /** The room host's video URL, reported down by the page. Drives the popup's
   *  "Open video" link so a mismatched machine can jump to the right video. */
  hostVideoUrl: string | null;

  // ─── Docked sidebar ───────────────────────────────────────────────────────
  /** True once the extension knows a room it could open a sidebar into. */
  roomKnown: boolean;
  /** True when some player tab is able to host the sidebar right now. */
  sidebarAvailable: boolean;
  /**
   * True while a companion frame is live in the room. The room tab watches this
   * to stand down: the sidebar is a full participant, so a room tab that stayed
   * connected would put the same person in the call twice.
   */
  sidebarActive: boolean;
  /**
   * True when this page's origin hasn't been allowed to use the extension yet
   * (see TRUSTED_SITE_ORIGINS). Every other field is blanked while it is.
   */
  needsApproval?: boolean;
}

/** What the popup is told: the state, plus the sites waiting to be allowed. */
export interface PopupStatePayload extends ExtensionStatePayload {
  pendingOrigins: string[];
}

/** The manifest `commands` entry that shows and hides the docked sidebar. */
export const TOGGLE_COMMAND = 'toggle-sidebar';

// ─── Sidebar host ⇄ companion frame ─────────────────────────────────────────
// window.postMessage between the streaming page's sidebar script and the room
// running in the frame it docked. Mirrored by website/src/services/sidebarFrame.ts.

/** Messages sent BY the companion frame TO the sidebar host. */
export const COMPANION_SOURCE = 'syncflix-companion';
/** Messages sent BY the sidebar host TO the companion frame. */
export const SIDEBAR_HOST_SOURCE = 'syncflix-sidebar';

// ─── Validation of what crosses from a page ──────────────────────────────────
// Page content is not ours: anything arriving from a window message is checked
// for shape before the worker acts on it or hands it to another tab.

const SYNC_EVENT_TYPES: readonly SyncEventType[] = [
  'PLAY',
  'PAUSE',
  'SEEK',
  'POSITION_UPDATE',
  'PLAYBACK_SPEED',
];

export function isSyncEnvelope(value: unknown): value is SyncEventEnvelope {
  if (!value || typeof value !== 'object') return false;
  const { event, payload } = value as Partial<SyncEventEnvelope>;
  return (
    typeof event === 'string' &&
    SYNC_EVENT_TYPES.includes(event) &&
    !!payload &&
    typeof payload === 'object' &&
    !Array.isArray(payload)
  );
}

// ─── window.postMessage envelopes ───────────────────────────────────────────

export interface WindowEnvelope {
  source: typeof PAGE_SOURCE | typeof EXT_SOURCE;
  v: number;
  type:
    | 'EXTENSION_PING'
    | 'EXTENSION_HELLO'
    | 'EXTENSION_STATE'
    | 'SYNC_EVENT'
    | 'HOST_VIDEO'
    | 'ROOM_INFO'
    | 'OPEN_SIDEBAR'
    | 'CLOSE_SIDEBAR'
    | 'FORGET_ROOM';
  payload?: unknown;
}

// ─── Netflix main-world bridge ──────────────────────────────────────────────
// Netflix's player breaks when the <video> element is driven directly: writing
// currentTime stalls it, and play()/pause() on the element desync its own state
// machine, which then re-asserts itself and produces a pause/play storm. So the
// isolated-world adapter asks a main-world script (netflix-page.ts) to drive
// playback through Netflix's own player API. window.postMessage is the only
// transport that crosses the isolated/main world boundary.

/** window message type: isolated-world adapter → main-world Netflix script. */
export const NETFLIX_CMD_TYPE = 'SYNCFLIX_NETFLIX_CMD';

export type NetflixCommand = 'seek' | 'play' | 'pause';

export interface NetflixCommandMessage {
  type: typeof NETFLIX_CMD_TYPE;
  action: NetflixCommand;
  /** Target position, `seek` only. */
  timeMs?: number;
}

// ─── Port messages (content scripts ⇄ service worker) ───────────────────────

export type PortMessage =
  | { type: 'GET_STATE' }
  | { type: 'EXTENSION_STATE'; payload: ExtensionStatePayload }
  | {
      type: 'ADAPTER_ATTACHED';
      payload: { platform: string; videoId: string | null; videoUrl: string | null };
    }
  | { type: 'ADAPTER_LOST' }
  | { type: 'SYNC_EVENT'; payload: SyncEventEnvelope }
  /** Page → worker: the room host's current video URL (for the popup link). */
  | { type: 'HOST_VIDEO'; payload: { url: string | null } }
  /** Page → worker: who we are and which room, so the sidebar can be opened. */
  | {
      type: 'ROOM_INFO';
      payload: RoomInfo;
      /**
       * Worker → sidebar only: when the launcher pill should take itself down.
       * Null (or absent) while a room tab or docked panel is open; otherwise
       * the end of the grace period after the last one closed.
       */
      offerUntil?: number | null;
    }
  /**
   * A request to dock the sidebar, and the worker's relay of it to the tab that
   * will host it. The payload is attached on the way down: the sidebar script
   * has no idea which room it belongs to until it's told.
   */
  | { type: 'OPEN_SIDEBAR'; payload?: RoomInfo; call?: CallHandoff }
  | { type: 'CLOSE_SIDEBAR' }
  /**
   * Worker → sidebar: the keyboard shortcut was pressed on this tab. Slides the
   * panel away if it is showing and back if it is collapsed - never a teardown,
   * so the call inside it carries on either way.
   */
  | { type: 'TOGGLE_SIDEBAR' }
  /** Page → worker: the user left the room - stop offering it on streaming pages. */
  | { type: 'FORGET_ROOM' };

/** One-shot messages from the popup (no port). */
export type PopupRequest =
  { type: 'GET_STATE' } | { type: 'OPEN_SIDEBAR' } | { type: 'APPROVE_ORIGIN'; origin: string };

/** Port names, so the service worker knows which kind of tab connected. */
export const BRIDGE_PORT = 'bridge';
export const PLAYER_PORT = 'player';
/** The sidebar host script on a streaming page - receives OPEN/CLOSE commands. */
export const SIDEBAR_PORT = 'sidebar';
/**
 * The room UI running *inside* the docked sidebar. Same script as BRIDGE_PORT,
 * different name: the worker has to tell a room tab (which must stand down when
 * the sidebar takes over) from the sidebar frame itself (which must not).
 */
export const COMPANION_PORT = 'companion';
