/**
 * Background service worker - a stateless message router.
 *
 * Routes:
 *   bridge tab (SyncFlix site)  → SYNC_EVENT → active player tab
 *   player tab (YouTube)        → SYNC_EVENT → every bridge tab
 *   player attach/detach        → EXTENSION_STATE → every bridge tab + popup
 *   room tab / popup            → OPEN_SIDEBAR → the player tab's sidebar host
 *
 * Registries are in-memory. MV3 may suspend this worker at any time; when it
 * revives, content scripts reconnect their ports (they retry on disconnect) and
 * re-announce their state, so the registry rebuilds itself losslessly.
 *
 * The one exception is the room identity: it has to outlive both the worker
 * *and* the room tab, because opening the sidebar from a streaming page is the
 * whole point of it - so that alone is mirrored into chrome.storage.local.
 */

import {
  BRIDGE_PORT,
  COMPANION_PORT,
  PLAYER_PORT,
  SIDEBAR_PORT,
  type CallHandoff,
  type ExtensionStatePayload,
  type PortMessage,
  type RoomInfo,
} from './messages';

interface PlayerEntry {
  port: chrome.runtime.Port;
  platform: string | null;
  videoId: string | null;
  videoUrl: string | null;
}

/**
 * Bridge ports are keyed by tab *and frame*: with the sidebar docked, a single
 * streaming tab holds both a player port and a companion frame, and a tab-only
 * key would have let one evict the other.
 */
type FrameKey = string;

function frameKey(port: chrome.runtime.Port): FrameKey {
  return `${port.sender?.tab?.id ?? -1}:${port.sender?.frameId ?? 0}`;
}

const bridgePorts = new Map<FrameKey, chrome.runtime.Port>(); // top-level room tabs
const companionPorts = new Map<FrameKey, chrome.runtime.Port>(); // docked sidebar frames
const sidebarPorts = new Map<number, chrome.runtime.Port>(); // tabId → sidebar host script
const playerPorts = new Map<number, PlayerEntry>();
let activePlayerTab: number | null = null;
// The room host's video URL, reported down by a bridge tab. In-memory like the
// rest - the page re-sends it on every extension-state change, so a revived
// worker re-learns it within one state round-trip.
let hostVideoUrl: string | null = null;

// ─── Room identity ──────────────────────────────────────────────────────────

const ROOM_INFO_KEY = 'syncflix_room_info';
const WATCH_MODE_KEY = 'syncflix_watch_mode_since';

/**
 * How long "watch mode is on" outlives the tab it was turned on in.
 *
 * Docking has to survive a full page navigation - clicking through to the next
 * episode reloads the page on some platforms, and without this the sidebar (and
 * the room with it) would silently disappear. But a flag that lived forever
 * would also re-dock a stale room onto a Netflix tab opened days later, so it
 * expires rather than being remembered outright.
 */
const WATCH_MODE_TTL_MS = 12 * 60 * 60 * 1000;

let roomInfo: RoomInfo | null = null;
/** When watch mode was last turned on, or 0 when it's off. */
let watchModeSince = 0;

function watchModeOn(): boolean {
  return watchModeSince > 0 && Date.now() - watchModeSince < WATCH_MODE_TTL_MS;
}

function setWatchMode(on: boolean): void {
  watchModeSince = on ? Date.now() : 0;
  void chrome.storage.local.set({ [WATCH_MODE_KEY]: watchModeSince });
}

/**
 * Re-read the persisted state on wake-up. Everything below tolerates a null
 * roomInfo, so nothing has to wait on this - it just fills in a moment later
 * and the next state broadcast carries it.
 */
void chrome.storage.local.get([ROOM_INFO_KEY, WATCH_MODE_KEY]).then((stored) => {
  const savedSince = Number(stored?.[WATCH_MODE_KEY]);
  if (Number.isFinite(savedSince) && !watchModeSince) watchModeSince = savedSince;

  const saved = stored?.[ROOM_INFO_KEY] as RoomInfo | undefined;
  if (saved && !roomInfo) {
    roomInfo = saved;
    broadcastState();
    pushRoomInfoToSidebars();
    // A page that loaded while we were suspended is waiting on exactly this.
    if (watchModeOn()) sidebarPorts.forEach(redock);
  }
});

/**
 * True when some *other* tab is already holding the room.
 *
 * The exclusion matters on a navigation: the departing document's companion
 * port can still be in the registry when its replacement announces itself, and
 * treating that as "someone else has it" would strand the new page with a
 * launcher pill and leave the user out of the room they were just in.
 */
function hasCompanionOutside(tabId: number): boolean {
  for (const key of companionPorts.keys()) {
    if (Number(key.split(':')[0]) !== tabId) return true;
  }
  return false;
}

/**
 * Put the sidebar back on a page that has just (re)loaded under watch mode.
 *
 * Refused while another tab holds the room: the panel is a full participant, so
 * a second one docking - say because two streaming tabs are open - would seat
 * the same person twice, which is the thing this whole handover exists to
 * prevent. That tab keeps its launcher pill, and clicking it hands the room
 * over deliberately.
 */
function redock(port: chrome.runtime.Port): void {
  const tabId = port.sender?.tab?.id;
  if (!roomInfo || !watchModeOn() || tabId === undefined) return;
  if (hasCompanionOutside(tabId)) return;
  port.postMessage({ type: 'OPEN_SIDEBAR', payload: roomInfo } satisfies PortMessage);
}

function setRoomInfo(next: RoomInfo): void {
  const same =
    roomInfo !== null &&
    roomInfo.code === next.code &&
    roomInfo.userId === next.userId &&
    roomInfo.username === next.username &&
    roomInfo.role === next.role &&
    roomInfo.origin === next.origin;
  if (same) return;

  roomInfo = next;
  void chrome.storage.local.set({ [ROOM_INFO_KEY]: next });
  broadcastState();
  pushRoomInfoToSidebars();
}

/** Keeps every streaming page's launcher in step with what room we know about. */
function pushRoomInfoToSidebars(): void {
  if (!roomInfo) return;
  const msg: PortMessage = { type: 'ROOM_INFO', payload: roomInfo };
  sidebarPorts.forEach((port) => port.postMessage(msg));
}

// ─── State ──────────────────────────────────────────────────────────────────

function currentState(): ExtensionStatePayload {
  const active = activePlayerTab !== null ? playerPorts.get(activePlayerTab) : undefined;
  return {
    status: active?.platform ? 'connected' : 'waiting',
    platform: active?.platform ?? null,
    version: chrome.runtime.getManifest().version,
    roomTabs: bridgePorts.size,
    playerTabs: playerPorts.size,
    videoId: active?.videoId ?? null,
    videoUrl: active?.videoUrl ?? null,
    hostVideoUrl,
    roomKnown: roomInfo !== null,
    sidebarAvailable: sidebarPorts.size > 0,
    sidebarActive: companionPorts.size > 0,
  };
}

/** Every page-side surface hears about state: room tabs and sidebar frames alike. */
function broadcastState(): void {
  const msg: PortMessage = { type: 'EXTENSION_STATE', payload: currentState() };
  bridgePorts.forEach((port) => port.postMessage(msg));
  companionPorts.forEach((port) => port.postMessage(msg));
}

/** Most recently attached player wins; fall back to any other attached tab. */
function pickAttachedPlayerTab(): number | null {
  for (const [tabId, entry] of playerPorts) {
    if (entry.platform) return tabId;
  }
  return null;
}

// ─── Docking the sidebar ────────────────────────────────────────────────────

/**
 * Where the sidebar should open: the tab holding the video, falling back to any
 * streaming tab that could host it. Without the fallback, asking for the
 * sidebar before a video has attached would silently do nothing.
 */
function pickSidebarTab(): number | null {
  if (activePlayerTab !== null && sidebarPorts.has(activePlayerTab)) return activePlayerTab;
  for (const tabId of playerPorts.keys()) {
    if (sidebarPorts.has(tabId)) return tabId;
  }
  const first = sidebarPorts.keys().next();
  return first.done ? null : first.value;
}

/**
 * Dock the sidebar and bring its tab forward.
 *
 * Focusing is not a nicety: the request usually comes from the room tab, and a
 * sidebar that opened in a background tab would look like nothing happened.
 */
async function openSidebar(call?: CallHandoff): Promise<boolean> {
  const tabId = pickSidebarTab();
  if (tabId === null || !roomInfo) return false;

  setWatchMode(true);
  // At most one panel holds the room. Asking for it here is deliberate, so any
  // other tab's panel gives way rather than the request being refused.
  sidebarPorts.forEach((port, id) => {
    if (id !== tabId) port.postMessage({ type: 'CLOSE_SIDEBAR' } satisfies PortMessage);
  });
  // `call` rides along with this one request and is never stored: it says what
  // was happening a second ago, which is not something a re-dock hours later
  // should act on. See CallHandoff.
  sidebarPorts
    .get(tabId)
    ?.postMessage({ type: 'OPEN_SIDEBAR', payload: roomInfo, call } satisfies PortMessage);

  try {
    const tab = await chrome.tabs.update(tabId, { active: true });
    if (tab?.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
  } catch {
    // The tab went away between picking it and focusing it. The sidebar message
    // is already gone; nothing left to do.
  }
  return true;
}

/** Closing is deliberate, so it turns watch mode off - no page will re-dock. */
function closeSidebars(): void {
  setWatchMode(false);
  const msg: PortMessage = { type: 'CLOSE_SIDEBAR' };
  sidebarPorts.forEach((port) => port.postMessage(msg));
}

// ─── Connections ────────────────────────────────────────────────────────────

chrome.runtime.onConnect.addListener((port) => {
  const tabId = port.sender?.tab?.id;
  if (tabId === undefined) return;

  if (port.name === BRIDGE_PORT || port.name === COMPANION_PORT) {
    const registry = port.name === BRIDGE_PORT ? bridgePorts : companionPorts;
    const key = frameKey(port);
    registry.set(key, port);
    // A companion appearing (or leaving) is what tells the room tab to stand
    // down (or come back), so both edges have to be announced.
    if (port.name === COMPANION_PORT) broadcastState();

    port.onMessage.addListener((msg: PortMessage) => {
      if (msg.type === 'GET_STATE') {
        port.postMessage({ type: 'EXTENSION_STATE', payload: currentState() } satisfies PortMessage);
      } else if (msg.type === 'SYNC_EVENT') {
        const target = activePlayerTab !== null ? playerPorts.get(activePlayerTab) : undefined;
        if (!target) {
          // No attached video tab - the event has nowhere to go. This used to be
          // a silent drop, which is indistinguishable from "sync is broken" when
          // debugging a second machine. Tell the page so the UI can say so.
          console.warn('[SyncFlix] dropped %s: no attached player tab', msg.payload.event);
          port.postMessage({
            type: 'EXTENSION_STATE',
            payload: currentState(),
          } satisfies PortMessage);
          return;
        }
        target.port.postMessage(msg);
      } else if (msg.type === 'HOST_VIDEO') {
        if (hostVideoUrl !== msg.payload.url) {
          hostVideoUrl = msg.payload.url;
          broadcastState();
        }
      } else if (msg.type === 'ROOM_INFO') {
        setRoomInfo(msg.payload);
      } else if (msg.type === 'OPEN_SIDEBAR') {
        void openSidebar(msg.call);
      } else if (msg.type === 'CLOSE_SIDEBAR') {
        closeSidebars();
      }
    });

    port.onDisconnect.addListener(() => {
      registry.delete(key);
      if (port.name === COMPANION_PORT) broadcastState();
    });
    return;
  }

  if (port.name === SIDEBAR_PORT) {
    sidebarPorts.set(tabId, port);
    // Tell it straight away what room it could open, so a page loaded after the
    // room was joined still shows its launcher - and dock it outright if watch
    // mode is on, which is how the sidebar survives a full page navigation.
    if (roomInfo) {
      port.postMessage({ type: 'ROOM_INFO', payload: roomInfo } satisfies PortMessage);
      redock(port);
    }
    broadcastState();

    port.onDisconnect.addListener(() => {
      sidebarPorts.delete(tabId);
      broadcastState();
    });
    return;
  }

  if (port.name === PLAYER_PORT) {
    playerPorts.set(tabId, { port, platform: null, videoId: null, videoUrl: null });

    port.onMessage.addListener((msg: PortMessage) => {
      const entry = playerPorts.get(tabId);
      if (!entry) return;

      if (msg.type === 'ADAPTER_ATTACHED') {
        entry.platform = msg.payload.platform;
        entry.videoId = msg.payload.videoId;
        entry.videoUrl = msg.payload.videoUrl;
        activePlayerTab = tabId; // most recent attach wins
        broadcastState();
      } else if (msg.type === 'ADAPTER_LOST') {
        entry.platform = null;
        entry.videoId = null;
        entry.videoUrl = null;
        if (activePlayerTab === tabId) activePlayerTab = pickAttachedPlayerTab();
        broadcastState();
      } else if (msg.type === 'SYNC_EVENT') {
        if (tabId !== activePlayerTab) return; // ignore non-active video tabs
        bridgePorts.forEach((bridge) => bridge.postMessage(msg));
        companionPorts.forEach((companion) => companion.postMessage(msg));
      }
    });

    port.onDisconnect.addListener(() => {
      playerPorts.delete(tabId);
      if (activePlayerTab === tabId) {
        activePlayerTab = pickAttachedPlayerTab();
      }
      broadcastState();
    });
  }
});

// One-shot messages, for contexts with no long-lived port (the popup).
chrome.runtime.onMessage.addListener((msg: { type?: string }, _sender, sendResponse) => {
  if (msg?.type === 'GET_STATE') {
    sendResponse(currentState());
    return;
  }
  if (msg?.type === 'OPEN_SIDEBAR') {
    void openSidebar().then((ok) => sendResponse({ ok }));
    return true; // response is async
  }
});
