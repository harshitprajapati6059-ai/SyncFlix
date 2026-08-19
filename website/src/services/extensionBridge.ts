/**
 * Extension bridge - the page side of the website ⇄ extension protocol.
 *
 * The extension's bridge content script listens on this same window. Messages
 * are tagged by direction: we send `syncflix-page`, the extension sends
 * `syncflix-ext`. The extension-side mirror of this protocol lives in
 * website/extension/src/messages.ts - keep the two in sync.
 *
 * Flow:
 *   - We post EXTENSION_PING until the extension answers EXTENSION_HELLO.
 *   - EXTENSION_STATE messages drive the ExtensionState shown in the room UI.
 *   - SYNC_EVENT messages carry playback events both ways:
 *       to the extension   → remote room events to apply to the video
 *       from the extension → local player actions to broadcast to the room
 */

import type { ExtensionState, SyncEventType } from '@/types/room';

const PAGE_SOURCE = 'syncflix-page';
const EXT_SOURCE = 'syncflix-ext';
const PROTOCOL_VERSION = 1;
const PING_INTERVAL_MS = 2000;

interface WindowEnvelope {
  source: string;
  v: number;
  type:
    | 'EXTENSION_PING'
    | 'EXTENSION_HELLO'
    | 'EXTENSION_STATE'
    | 'SYNC_EVENT'
    | 'HOST_VIDEO'
    | 'ROOM_INFO'
    | 'OPEN_SIDEBAR'
    | 'CLOSE_SIDEBAR';
  payload?: unknown;
}

/** Who we are and which room, so the extension can open the sidebar itself. */
export interface RoomInfoForExtension {
  code: string;
  userId: string;
  username: string;
  role: 'host' | 'viewer';
}

function post(type: WindowEnvelope['type'], payload?: unknown): void {
  if (typeof window === 'undefined') return;
  const envelope: WindowEnvelope = { source: PAGE_SOURCE, v: PROTOCOL_VERSION, type, payload };
  window.postMessage(envelope, window.location.origin);
}

/** Forward a remote room event to the extension so it's applied to the video. */
export function sendSyncEventToExtension(
  event: SyncEventType,
  payload: Record<string, unknown>
): void {
  post('SYNC_EVENT', { event, payload });
}

/** Report the room host's video URL so the popup can offer an "Open video" link. */
export function sendHostVideoToExtension(url: string | null): void {
  post('HOST_VIDEO', { url });
}

/**
 * Tell the extension which room this tab is in and who it is.
 *
 * The extension persists it, which is what lets the sidebar be opened from a
 * streaming page long after this tab is gone - and what supplies the identity
 * the sidebar frame runs under, since Chrome partitions storage for a
 * third-party frame and it cannot read this origin's own sessionStorage.
 */
export function sendRoomInfoToExtension(info: RoomInfoForExtension): void {
  post('ROOM_INFO', info);
}

/**
 * The call to carry into the sidebar, if this tab is on one.
 *
 * Media can't be moved between documents, so a handover during a call is
 * always a leave and a re-join. What travels is the shape of it - camera and
 * mic as they were - so the panel comes up the way the tab went down instead
 * of dropping the user on a "Join call" button with their camera off.
 */
export interface CallHandoffForExtension {
  camera: boolean;
  mic: boolean;
}

/** Ask the extension to dock the room into the streaming tab. */
export function openExtensionSidebar(call?: CallHandoffForExtension): void {
  post('OPEN_SIDEBAR', call ? { call } : undefined);
}

/** Ask the extension to tear the sidebar down and hand the room back. */
export function closeExtensionSidebar(): void {
  post('CLOSE_SIDEBAR');
}

export interface ExtensionBridgeHandlers {
  /** Extension status changed (installed / video attached / lost). */
  onStateChange: (state: ExtensionState) => void;
  /** A local player action (or position report) arrived from the video tab. */
  onPlayerEvent: (event: SyncEventType, payload: Record<string, unknown>) => void;
}

/**
 * Start listening for the extension and ping until it answers.
 * Returns a cleanup function.
 */
export function connectExtensionBridge(handlers: ExtensionBridgeHandlers): () => void {
  if (typeof window === 'undefined') return () => undefined;

  let helloReceived = false;

  /**
   * The last full picture the extension gave us.
   *
   * Two kinds of message arrive without the sidebar fields: the HELLO
   * handshake, and the "my port dropped" notice the content script sends when
   * Chrome recycles the extension's service worker. Neither one is evidence
   * that the sidebar went away - the docked panel lives in the streaming page
   * and outlives the worker entirely - so an absent field means *unknown* and
   * carries the last known value forward. Reading it as `false` is what used to
   * hand the room back to a tab mid-handover, dropping the call with it.
   */
  let last: ExtensionState | null = null;

  const emit = (state: ExtensionState) => {
    last = state;
    handlers.onStateChange(state);
  };

  const onMessage = (event: MessageEvent) => {
    if (event.source !== window) return;
    const data = event.data as WindowEnvelope | undefined;
    if (!data || data.source !== EXT_SOURCE) return;

    if (data.type === 'EXTENSION_HELLO') {
      helloReceived = true;
      const { version } = (data.payload ?? {}) as { version?: string };
      emit({
        status: 'waiting',
        platform: null,
        version: version ?? last?.version ?? null,
        videoId: null,
        videoUrl: null,
        sidebarAvailable: last?.sidebarAvailable ?? false,
        sidebarActive: last?.sidebarActive ?? false,
      });
    } else if (data.type === 'EXTENSION_STATE') {
      const state = (data.payload ?? {}) as {
        status?: 'connected' | 'waiting';
        platform?: string | null;
        version?: string;
        videoId?: string | null;
        videoUrl?: string | null;
        sidebarAvailable?: boolean;
        sidebarActive?: boolean;
      };
      emit({
        status: state.status ?? 'waiting',
        platform: state.platform ?? null,
        version: state.version || last?.version || null,
        videoId: state.videoId ?? null,
        videoUrl: state.videoUrl ?? null,
        sidebarAvailable: state.sidebarAvailable ?? last?.sidebarAvailable ?? false,
        sidebarActive: state.sidebarActive ?? last?.sidebarActive ?? false,
      });
    } else if (data.type === 'SYNC_EVENT') {
      const { event: syncEvent, payload } = (data.payload ?? {}) as {
        event?: SyncEventType;
        payload?: Record<string, unknown>;
      };
      if (syncEvent) handlers.onPlayerEvent(syncEvent, payload ?? {});
    }
  };

  window.addEventListener('message', onMessage);

  post('EXTENSION_PING');
  const pingTimer = window.setInterval(() => {
    if (helloReceived) {
      window.clearInterval(pingTimer);
      return;
    }
    post('EXTENSION_PING');
  }, PING_INTERVAL_MS);

  return () => {
    window.removeEventListener('message', onMessage);
    window.clearInterval(pingTimer);
  };
}
