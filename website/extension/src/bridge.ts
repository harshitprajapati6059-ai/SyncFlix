/**
 * Bridge content script - runs on the SyncFlix website.
 *
 * Relays messages between the room page (via window.postMessage) and the
 * background service worker (via a long-lived Port):
 *
 *   page EXTENSION_PING  → reply EXTENSION_HELLO, forward GET_STATE to worker
 *   page SYNC_EVENT      → worker (routed to the active video tab)
 *   page ROOM_INFO       → worker (identity for the docked sidebar)
 *   page OPEN/CLOSE_SIDEBAR → worker (dock or tear down the sidebar)
 *   worker SYNC_EVENT    → page (local player actions from the video tab)
 *   worker EXTENSION_STATE → page (drives the ExtensionState UI)
 *   worker FORGET_ROOM   → page (the room was left from the docked panel)
 *
 * It runs in frames as well as top-level tabs, because the docked sidebar is an
 * iframe of this same site and needs the very same relay - that is what lets
 * playback sync keep working after the original room tab is closed.
 */

import {
  BRIDGE_PORT,
  COMPANION_PORT,
  EXT_SOURCE,
  PAGE_SOURCE,
  PROTOCOL_VERSION,
  type CallHandoff,
  type ExtensionStatePayload,
  type PortMessage,
  type RoomInfo,
  type WindowEnvelope,
} from './messages';
import { adapterForHost } from './adapters/index';

const RECONNECT_DELAY_MS = 1000;

/**
 * Being framed means we are the panel docked into a streaming page - or that
 * some other site has framed the room, which is anyone's to do. The worker
 * needs the two told apart: a room tab stands down while the sidebar holds the
 * room, and it can only know to do that if the sidebar announces itself as
 * something else.
 */
const isCompanion = window.top !== window.self;
const PORT_NAME = isCompanion ? COMPANION_PORT : BRIDGE_PORT;

/**
 * True for a frame the sidebar could have created: a direct child of a page on
 * a platform we support. Anything else framing the room gets no bridge at all -
 * otherwise any site could embed the room, receive the visitor's player events
 * through it, and tell their room tab to stand down. (The worker re-checks this
 * from its side; this just keeps such frames from even knocking.)
 */
function dockedInStreamingPage(): boolean {
  const ancestors = window.location.ancestorOrigins;
  if (!ancestors || ancestors.length !== 1) return false;
  // Masked by a referrer policy. The sidebar sets one that keeps the origin
  // (see ensureFrame), and the worker vets the frame regardless, so an opaque
  // entry is not reason enough to break a real panel.
  if (ancestors[0] === 'null') return true;
  try {
    const top = new URL(ancestors[0]);
    return top.protocol === 'https:' && adapterForHost(top.hostname) !== undefined;
  } catch {
    return false;
  }
}

const enabled = !isCompanion || dockedInStreamingPage();
let approvalHinted = false;

let port: chrome.runtime.Port | null = null;
/** The last thing the worker told us, so a degraded notice can keep the parts of it that still hold. */
let lastState: ExtensionStatePayload | null = null;

function postToPage(type: WindowEnvelope['type'], payload?: unknown): void {
  const envelope: WindowEnvelope = { source: EXT_SOURCE, v: PROTOCOL_VERSION, type, payload };
  window.postMessage(envelope, window.location.origin);
}

function connect(): void {
  try {
    port = chrome.runtime.connect({ name: PORT_NAME });
  } catch {
    // Extension was reloaded/updated and this content script is orphaned.
    port = null;
    return;
  }

  port.onMessage.addListener((msg: PortMessage) => {
    if (msg.type === 'EXTENSION_STATE') {
      lastState = msg.payload;
      if (msg.payload.needsApproval && !approvalHinted) {
        approvalHinted = true;
        console.info(
          '[SyncFlix] %s is not a known SyncFlix site, so the extension is ignoring it. ' +
            'If this is your own deployment or dev tunnel, click the SyncFlix toolbar icon and choose "Allow".',
          window.location.origin
        );
      }
      postToPage('EXTENSION_STATE', msg.payload);
    } else if (msg.type === 'SYNC_EVENT') {
      postToPage('SYNC_EVENT', msg.payload);
    } else if (msg.type === 'FORGET_ROOM') {
      // The room was left from the docked panel. A tab that handed the room
      // over must not take it back - see forgetRoom in the worker.
      postToPage('FORGET_ROOM');
    }
  });

  port.onDisconnect.addListener(() => {
    // Worker suspended or extension reloaded - tell the page we're degraded,
    // then keep retrying (a revived worker accepts the reconnect immediately).
    //
    // Only the parts that genuinely went with the worker are cleared. The
    // docked sidebar is a frame in a streaming page and is still there, so
    // reporting it as gone would tell a handed-over room tab to take the room
    // back - dropping the sidebar's call a second later when we reconnect and
    // the truth arrives. The player fields go because routing to the video tab
    // really has stopped.
    port = null;
    postToPage('EXTENSION_STATE', {
      ...lastState,
      status: 'waiting',
      platform: null,
      videoId: null,
      videoUrl: null,
    });
    // An extension that was reloaded or updated leaves this script orphaned:
    // chrome.runtime is gone and no reconnect can ever succeed. Chrome does not
    // re-inject into open tabs, so only a page refresh brings sync back.
    if (!chrome.runtime?.id) {
      console.warn(
        '[SyncFlix] The extension was reloaded or updated - refresh this tab to reconnect.'
      );
      return;
    }
    window.setTimeout(connect, RECONNECT_DELAY_MS);
  });

  port.postMessage({ type: 'GET_STATE' } satisfies PortMessage);
}

function onPageMessage(event: MessageEvent): void {
  if (event.source !== window) return;
  const data = event.data as WindowEnvelope | undefined;
  if (!data || data.source !== PAGE_SOURCE) return;

  if (data.type === 'EXTENSION_PING') {
    postToPage('EXTENSION_HELLO', {
      version: chrome.runtime.getManifest().version,
      isCompanion,
    });
    if (port) {
      port.postMessage({ type: 'GET_STATE' } satisfies PortMessage);
    } else {
      connect();
    }
  } else if (data.type === 'SYNC_EVENT') {
    port?.postMessage({ type: 'SYNC_EVENT', payload: data.payload } as PortMessage);
  } else if (data.type === 'HOST_VIDEO') {
    const { url } = (data.payload ?? {}) as { url?: string | null };
    port?.postMessage({ type: 'HOST_VIDEO', payload: { url: url ?? null } } satisfies PortMessage);
  } else if (data.type === 'ROOM_INFO') {
    // The page knows the room and who it is; we know the origin it's served
    // from, which is what the sidebar needs to build its frame URL.
    const info = (data.payload ?? {}) as Omit<RoomInfo, 'origin'>;
    if (info.code && info.userId) {
      port?.postMessage({
        type: 'ROOM_INFO',
        payload: { ...info, origin: window.location.origin },
      } satisfies PortMessage);
    }
  } else if (data.type === 'OPEN_SIDEBAR') {
    // A call in progress travels with the request, so the panel can resume it.
    // Absent when the room tab wasn't on a call, which is the ordinary case.
    const { call } = (data.payload ?? {}) as { call?: CallHandoff };
    port?.postMessage({
      type: 'OPEN_SIDEBAR',
      ...(call ? { call: { camera: call.camera === true, mic: call.mic === true } } : {}),
    } satisfies PortMessage);
  } else if (data.type === 'CLOSE_SIDEBAR') {
    port?.postMessage({ type: 'CLOSE_SIDEBAR' } satisfies PortMessage);
  } else if (data.type === 'FORGET_ROOM') {
    port?.postMessage({ type: 'FORGET_ROOM' } satisfies PortMessage);
  }
}

if (enabled) {
  window.addEventListener('message', onPageMessage);
  connect();
}
