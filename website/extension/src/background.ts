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
 * The exceptions are what has to outlive both the worker *and* the room tab:
 * the room identity (opening the sidebar from a streaming page is the whole
 * point of it), watch mode, and the dev sites the user has allowed - those are
 * mirrored into chrome.storage.local.
 *
 * ─── Trust ──────────────────────────────────────────────────────────────────
 * The bridge is injected into every *.netlify.app and dev-tunnel page, which is
 * to say pages anyone can publish. So a port's origin decides what it gets: a
 * SyncFlix origin (TRUSTED_SITE_ORIGINS, or one the user allowed in the popup)
 * is routed normally; anything else is answered with a blank state and its
 * messages are dropped. A companion port additionally has to be a frame inside
 * a streaming tab our sidebar host runs in, on the room's own origin - so a
 * random page framing the site can't pose as the docked panel.
 */

import {
  BRIDGE_PORT,
  COMPANION_PORT,
  PLAYER_PORT,
  SIDEBAR_PORT,
  TOGGLE_COMMAND,
  TRUSTED_SITE_ORIGINS,
  isSyncEnvelope,
  type CallHandoff,
  type ExtensionStatePayload,
  type PopupRequest,
  type PopupStatePayload,
  type PortMessage,
  type RoomInfo,
} from './messages';
import { isStreamingUrl } from './adapters/index';

interface PlayerEntry {
  port: chrome.runtime.Port;
  platform: string | null;
  videoId: string | null;
  videoUrl: string | null;
  /** Order in which this tab last went from "no video" to "attached". */
  attachedSeq: number;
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

const bridgePorts = new Map<FrameKey, chrome.runtime.Port>(); // top-level SyncFlix site tabs
/**
 * The bridge ports that are actually in a room - the ones that have told us
 * which.
 *
 * The bridge runs on every page of the site, not just the room page, so a port
 * on a SyncFlix origin proves only that some page of the site is open. Counting
 * each of those as a room meant the landing page, left open in a tab, kept a
 * room "open" for as long as it sat there: the launcher pill stayed on every
 * streaming page long after the room tab had closed, and the popup reported a
 * connected room tab that did not exist.
 */
const roomBridgePorts = new Set<chrome.runtime.Port>();
const companionPorts = new Map<FrameKey, chrome.runtime.Port>(); // docked sidebar frames
const sidebarPorts = new Map<number, chrome.runtime.Port>(); // tabId → sidebar host script
const playerPorts = new Map<number, PlayerEntry>();
let activePlayerTab: number | null = null;
let attachCounter = 0;
// The room host's video URL, reported down by a bridge tab. In-memory like the
// rest - the page re-sends it on every extension-state change, so a revived
// worker re-learns it within one state round-trip.
let hostVideoUrl: string | null = null;

// ─── Persisted state ────────────────────────────────────────────────────────

const ROOM_INFO_KEY = 'syncflix_room_info';
const ROOM_SEEN_KEY = 'syncflix_room_seen_at';
const WATCH_MODE_KEY = 'syncflix_watch_mode_since';
const WATCH_TAB_KEY = 'syncflix_watch_tab';
const APPROVED_ORIGINS_KEY = 'syncflix_approved_origins';
/** chrome.storage.session: which tab was routing playback when we were suspended. */
const ACTIVE_TAB_KEY = 'syncflix_active_player_tab';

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

/**
 * How long a room stays on offer (the launcher pill on every streaming page)
 * after the last room surface - a room tab or the docked panel - closed.
 *
 * The pill is for someone who is in a room right now. It used to stay up for
 * twelve hours after the room tab went, so anyone who had used SyncFlix once
 * that day carried a "Watch together" button over every YouTube video they
 * watched alone afterwards. Now it lasts only as long as a page reload, an
 * episode change or switching tabs needs to bridge.
 */
const ROOM_OFFER_GRACE_MS = 2 * 60 * 1000;
/** Refreshing the "room last seen" stamp more often than this is pointless writes. */
const ROOM_SEEN_WRITE_MS = 60 * 1000;

/**
 * After a restart every player tab re-attaches at once, in whatever order its
 * reconnect timer fires. For this long the tab that was routing before the
 * restart is preferred, so a background tab can't win that race.
 */
const RESTORE_PREFERENCE_MS = 5000;

let roomInfo: RoomInfo | null = null;
let roomSeenAt = 0;
let roomSeenWrittenAt = 0;
/** When watch mode was last turned on, or 0 when it's off. */
let watchModeSince = 0;
/** The tab watch mode belongs to. Closing that tab ends watch mode. */
let watchTabId: number | null = null;
let approvedOrigins = new Set<string>();
/** Untrusted origins that have a room page open right now, for the popup to offer. */
const pendingOrigins = new Set<string>();
let restoredActiveTab: number | null = null;
let restoredUntil = 0;

/**
 * Everything that reads persisted state waits on this. Port messages are
 * chained on it in arrival order, so a worker woken *by* a message still sees
 * the stored room and the allowed origins before it acts on that message.
 */
const ready: Promise<void> = Promise.all([
  chrome.storage.local.get([
    ROOM_INFO_KEY,
    ROOM_SEEN_KEY,
    WATCH_MODE_KEY,
    WATCH_TAB_KEY,
    APPROVED_ORIGINS_KEY,
  ]),
  chrome.storage.session.get(ACTIVE_TAB_KEY).catch(() => ({}) as Record<string, unknown>),
])
  .then(([stored, session]) => {
    const savedSince = Number(stored?.[WATCH_MODE_KEY]);
    if (Number.isFinite(savedSince)) watchModeSince = savedSince;
    const savedTab = Number(stored?.[WATCH_TAB_KEY]);
    watchTabId = Number.isInteger(savedTab) && savedTab >= 0 ? savedTab : null;

    const saved = stored?.[ROOM_INFO_KEY] as RoomInfo | undefined;
    if (saved) roomInfo = saved;
    const seen = Number(stored?.[ROOM_SEEN_KEY]);
    // No stamp means no record of the room being open recently: not on offer.
    roomSeenAt = Number.isFinite(seen) && seen > 0 ? seen : 0;

    const approved = stored?.[APPROVED_ORIGINS_KEY];
    if (Array.isArray(approved)) {
      approvedOrigins = new Set(approved.filter((o): o is string => typeof o === 'string'));
    }

    const active = Number((session as Record<string, unknown>)?.[ACTIVE_TAB_KEY]);
    if (Number.isInteger(active) && active >= 0) {
      restoredActiveTab = active;
      restoredUntil = Date.now() + RESTORE_PREFERENCE_MS;
    }
  })
  .catch(() => undefined);

// A worker that restarted with no tabs left to reconnect must not keep showing
// whatever badge the last one set.
void ready.then(() => updateBadge());

// ─── Trust ──────────────────────────────────────────────────────────────────

function originOf(port: chrome.runtime.Port): string {
  return port.sender?.origin ?? '';
}

function isTrustedOrigin(origin: string): boolean {
  return TRUSTED_SITE_ORIGINS.includes(origin) || approvedOrigins.has(origin);
}

/** A room tab on a SyncFlix origin, i.e. one we route for. */
function isTrustedBridge(port: chrome.runtime.Port): boolean {
  return port.sender?.frameId === 0 && isTrustedOrigin(originOf(port));
}

/**
 * The docked panel, really docked: a subframe of a streaming tab our sidebar
 * host is running in, served from the origin of the room it was opened for.
 *
 * Checked on use rather than once on connect, because after a worker restart
 * the companion and its tab's sidebar host reconnect in either order.
 */
function isLiveCompanion(port: chrome.runtime.Port): boolean {
  const tabId = port.sender?.tab?.id;
  if (tabId === undefined || !port.sender?.frameId) return false;
  if (!sidebarPorts.has(tabId)) return false;
  const origin = originOf(port);
  return roomInfo !== null && roomInfo.origin === origin && isTrustedOrigin(origin);
}

function liveCompanionTabs(): number[] {
  const tabs: number[] = [];
  companionPorts.forEach((port) => {
    if (isLiveCompanion(port)) tabs.push(port.sender!.tab!.id!);
  });
  return tabs;
}

function approveOrigin(origin: string): void {
  if (!pendingOrigins.has(origin)) return; // only what actually asked
  pendingOrigins.delete(origin);
  approvedOrigins.add(origin);
  void chrome.storage.local.set({ [APPROVED_ORIGINS_KEY]: [...approvedOrigins] });
  broadcastState();
}

/** Drop an origin from the popup's list once none of its room pages is open. */
function prunePending(origin: string): void {
  for (const port of bridgePorts.values()) if (originOf(port) === origin) return;
  pendingOrigins.delete(origin);
}

// ─── Room identity ──────────────────────────────────────────────────────────

function watchModeOn(): boolean {
  return watchModeSince > 0 && Date.now() - watchModeSince < WATCH_MODE_TTL_MS;
}

function setWatchMode(on: boolean, tabId: number | null = null): void {
  watchModeSince = on ? Date.now() : 0;
  watchTabId = on ? tabId : null;
  void chrome.storage.local.set({ [WATCH_MODE_KEY]: watchModeSince, [WATCH_TAB_KEY]: watchTabId });
}

/** True while some room surface (room tab or docked panel) is open. */
function roomSurfaceOpen(): boolean {
  return roomBridgePorts.size > 0 || liveCompanionTabs().length > 0;
}

/** The room to offer, or null once nobody is in it here (see ROOM_OFFER_GRACE_MS). */
function knownRoom(): RoomInfo | null {
  if (!roomInfo) return null;
  if (roomSurfaceOpen() || Date.now() - roomSeenAt < ROOM_OFFER_GRACE_MS) return roomInfo;
  return null;
}

/**
 * When a page's launcher should take itself down: null while a room surface is
 * open (offer stands), otherwise the end of the grace period. Sent with the
 * room so each page runs its own timer - a suspended worker can't be relied on
 * to come back and say so.
 */
function offerUntil(): number | null {
  return roomSurfaceOpen() ? null : roomSeenAt + ROOM_OFFER_GRACE_MS;
}

function touchRoomSeen(force = false): void {
  roomSeenAt = Date.now();
  if (!force && roomSeenAt - roomSeenWrittenAt < ROOM_SEEN_WRITE_MS) return;
  roomSeenWrittenAt = roomSeenAt;
  void chrome.storage.local.set({ [ROOM_SEEN_KEY]: roomSeenAt });
}

/** Shape-check a page's ROOM_INFO. The origin is the port's, never the page's word. */
function parseRoomInfo(value: unknown, origin: string): RoomInfo | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<RoomInfo>;
  const ok = (s: unknown, max: number): s is string =>
    typeof s === 'string' && s.length > 0 && s.length <= max;
  if (!ok(v.code, 64) || !ok(v.userId, 128)) return null;
  if (v.role !== 'host' && v.role !== 'viewer') return null;
  const username = typeof v.username === 'string' ? v.username.slice(0, 64) : '';
  return { code: v.code, userId: v.userId, username, role: v.role, origin };
}

/**
 * True when some *other* tab is already holding the room.
 *
 * The exclusion matters on a navigation: the departing document's companion
 * port can still be in the registry when its replacement announces itself, and
 * treating that as "someone else has it" would strand the new page with a
 * launcher pill and leave the user out of the room they were just in.
 */
function hasCompanionOutside(tabId: number): boolean {
  return liveCompanionTabs().some((id) => id !== tabId);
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
  const room = knownRoom();
  if (!room || !watchModeOn() || tabId === undefined) return;
  if (hasCompanionOutside(tabId)) return;
  // A restored session gives tabs new ids; watch mode follows the page it lands on.
  if (watchTabId !== tabId) setWatchMode(true, tabId);
  port.postMessage({ type: 'OPEN_SIDEBAR', payload: room } satisfies PortMessage);
}

function setRoomInfo(next: RoomInfo): void {
  touchRoomSeen();
  const same =
    roomInfo !== null &&
    roomInfo.code === next.code &&
    roomInfo.userId === next.userId &&
    roomInfo.username === next.username &&
    roomInfo.role === next.role &&
    roomInfo.origin === next.origin;
  if (same) {
    // Same room, but this may be a room tab reopening after the offer started
    // running down - the pages need to hear that it stands again.
    pushRoomInfoToSidebars();
    return;
  }

  roomInfo = next;
  void chrome.storage.local.set({ [ROOM_INFO_KEY]: next });
  broadcastState();
  pushRoomInfoToSidebars();
}

/**
 * The user left the room: stop offering it anywhere, and take the panel down.
 *
 * `fromPanel` is set when the goodbye was said in the docked panel. A room tab
 * that handed the room over is still open behind it, standing by to take the
 * room back the moment the panel goes - which, after a deliberate Leave, walked
 * the user straight back into the room they had just left. Those tabs are told
 * it was a leave, so they can go home instead.
 */
function forgetRoom(fromPanel = false): void {
  roomInfo = null;
  void chrome.storage.local.remove([ROOM_INFO_KEY, ROOM_SEEN_KEY]);
  setWatchMode(false);
  const msg: PortMessage = { type: 'FORGET_ROOM' };
  sidebarPorts.forEach((port) => port.postMessage(msg));
  if (fromPanel) {
    bridgePorts.forEach((port) => {
      if (isTrustedBridge(port)) port.postMessage(msg);
    });
  }
  broadcastState();
}

/** Keeps every streaming page's launcher in step with what room we know about. */
function pushRoomInfoToSidebars(): void {
  const room = knownRoom();
  if (!room) return;
  const msg: PortMessage = { type: 'ROOM_INFO', payload: room, offerUntil: offerUntil() };
  sidebarPorts.forEach((port) => port.postMessage(msg));
}

// ─── State ──────────────────────────────────────────────────────────────────

function currentState(): ExtensionStatePayload {
  const active = activePlayerTab !== null ? playerPorts.get(activePlayerTab) : undefined;
  const roomTabs = liveCompanionTabs().length + roomBridgePorts.size;
  return {
    status: active?.platform ? 'connected' : 'waiting',
    platform: active?.platform ?? null,
    version: chrome.runtime.getManifest().version,
    roomTabs,
    playerTabs: playerPorts.size,
    roomCode: knownRoom()?.code ?? null,
    videoId: active?.videoId ?? null,
    videoUrl: active?.videoUrl ?? null,
    hostVideoUrl,
    roomKnown: knownRoom() !== null,
    sidebarAvailable: sidebarPorts.size > 0,
    sidebarActive: liveCompanionTabs().length > 0,
  };
}

/** What an unvetted page is told: that the extension exists, and nothing else. */
function blankState(needsApproval: boolean): ExtensionStatePayload {
  return {
    status: 'waiting',
    platform: null,
    version: chrome.runtime.getManifest().version,
    roomTabs: 0,
    playerTabs: 0,
    roomCode: null,
    videoId: null,
    videoUrl: null,
    hostVideoUrl: null,
    roomKnown: false,
    sidebarAvailable: false,
    sidebarActive: false,
    needsApproval,
  };
}

/** A page-side port may act, and be told things, only once it is vetted. */
function isVetted(port: chrome.runtime.Port): boolean {
  return port.name === BRIDGE_PORT ? isTrustedBridge(port) : isLiveCompanion(port);
}

function stateFor(port: chrome.runtime.Port): ExtensionStatePayload {
  if (isVetted(port)) return currentState();
  return blankState(!isTrustedOrigin(originOf(port)));
}

// ─── Toolbar badge ──────────────────────────────────────────────────────────

const BADGE_SYNCED = '#34d399';
const BADGE_WAITING = '#facc15';
/** Null until the first write, so a restarted worker always states its badge once. */
let badgeShown: string | null = null;

/**
 * The state of the chain, readable from the toolbar without opening anything:
 * "ON" while a room is driving a video, "..." while a room is open but has no
 * video to drive yet, and nothing at all when no room is open here.
 *
 * Keyed off a room surface being open *right now*, not off the room still being
 * on offer: every change to that is a port connecting or closing, so the badge
 * can never be left showing a room that went away while the worker slept.
 */
function updateBadge(): void {
  const active = activePlayerTab !== null ? playerPorts.get(activePlayerTab) : undefined;
  const text = !roomSurfaceOpen() ? '' : active?.platform ? 'ON' : '...';
  if (text === badgeShown) return;
  badgeShown = text;
  try {
    void chrome.action.setBadgeText({ text });
    if (text) {
      void chrome.action.setBadgeBackgroundColor({
        color: text === 'ON' ? BADGE_SYNCED : BADGE_WAITING,
      });
    }
  } catch {
    // No toolbar button to badge (the API is absent in some embedders).
  }
}

/** Every page-side surface hears about state: room tabs and sidebar frames alike. */
function broadcastState(): void {
  updateBadge();
  bridgePorts.forEach((port) =>
    port.postMessage({ type: 'EXTENSION_STATE', payload: stateFor(port) } satisfies PortMessage)
  );
  companionPorts.forEach((port) =>
    port.postMessage({ type: 'EXTENSION_STATE', payload: stateFor(port) } satisfies PortMessage)
  );
}

/**
 * Which player tab the room drives.
 *
 * The tab the room is docked into, if it has a video - that is the one you are
 * watching. Otherwise the tab that most recently *started* showing a video:
 * only the first attach counts, so a background tab moving on to its next
 * autoplay video can't take the room away from the one in front of you.
 */
function pickActivePlayer(): number | null {
  for (const tabId of liveCompanionTabs()) {
    if (playerPorts.get(tabId)?.platform) return tabId;
  }
  if (restoredActiveTab !== null && Date.now() < restoredUntil) {
    if (playerPorts.get(restoredActiveTab)?.platform) return restoredActiveTab;
  }
  let best: number | null = null;
  let bestSeq = -1;
  playerPorts.forEach((entry, tabId) => {
    if (entry.platform && entry.attachedSeq > bestSeq) {
      best = tabId;
      bestSeq = entry.attachedSeq;
    }
  });
  return best;
}

function refreshActivePlayer(): void {
  const next = pickActivePlayer();
  if (next === activePlayerTab) return;
  activePlayerTab = next;
  void chrome.storage.session.set({ [ACTIVE_TAB_KEY]: next }).catch(() => undefined);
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
async function openSidebar(call?: CallHandoff, preferTab?: number): Promise<boolean> {
  // The tab the request was made from wins when it can host the panel: asking
  // for the sidebar while looking at a video means beside *that* video.
  const tabId =
    preferTab !== undefined && sidebarPorts.has(preferTab) ? preferTab : pickSidebarTab();
  const room = knownRoom();
  if (tabId === null || !room) return false;

  setWatchMode(true, tabId);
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
    ?.postMessage({ type: 'OPEN_SIDEBAR', payload: room, call } satisfies PortMessage);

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

/**
 * The keyboard shortcut. On the tab that holds the panel it slides it away and
 * back - the call inside carries on either way; anywhere else it docks the
 * room, exactly as the popup's button would.
 */
function toggleSidebar(tabId: number | undefined): void {
  if (tabId !== undefined && liveCompanionTabs().includes(tabId)) {
    sidebarPorts.get(tabId)?.postMessage({ type: 'TOGGLE_SIDEBAR' } satisfies PortMessage);
    return;
  }
  void openSidebar(undefined, tabId);
}

// Optional chaining: `commands` only exists when the manifest declares one.
chrome.commands?.onCommand.addListener((command, tab) => {
  if (command !== TOGGLE_COMMAND) return;
  void ready.then(() => toggleSidebar(tab?.id));
});

// Closing the docked tab is leaving watch mode, not navigating within it - left
// on, the next Netflix tab opened today would pull the room into itself.
chrome.tabs.onRemoved.addListener((tabId) => {
  void ready.then(() => {
    if (watchTabId === tabId) setWatchMode(false);
  });
});

// ─── Connections ────────────────────────────────────────────────────────────

function onPagePortMessage(port: chrome.runtime.Port, msg: PortMessage): void {
  if (msg.type === 'GET_STATE') {
    port.postMessage({ type: 'EXTENSION_STATE', payload: stateFor(port) } satisfies PortMessage);
    return;
  }
  // Nothing below is accepted from a page we haven't vetted.
  if (!isVetted(port)) return;

  if (msg.type === 'SYNC_EVENT') {
    if (!isSyncEnvelope(msg.payload)) return;
    const target = activePlayerTab !== null ? playerPorts.get(activePlayerTab) : undefined;
    if (!target) {
      // No attached video tab - the event has nowhere to go. This used to be
      // a silent drop, which is indistinguishable from "sync is broken" when
      // debugging a second machine. Tell the page so the UI can say so.
      console.warn('[SyncFlix] dropped %s: no attached player tab', msg.payload.event);
      port.postMessage({ type: 'EXTENSION_STATE', payload: currentState() } satisfies PortMessage);
      return;
    }
    target.port.postMessage({ type: 'SYNC_EVENT', payload: msg.payload } satisfies PortMessage);
  } else if (msg.type === 'HOST_VIDEO') {
    // Becomes a link the popup opens in a new tab, so only a real video page
    // on a platform we support is taken - never chrome://, file:, javascript:.
    const url = msg.payload?.url;
    const next = isStreamingUrl(url) ? url : null;
    if (hostVideoUrl !== next) {
      hostVideoUrl = next;
      broadcastState();
    }
  } else if (msg.type === 'ROOM_INFO') {
    const info = parseRoomInfo(msg.payload, originOf(port));
    if (info) {
      // Before setRoomInfo, which tells the streaming pages whether a room
      // surface is open.
      if (port.name === BRIDGE_PORT) roomBridgePorts.add(port);
      setRoomInfo(info);
    }
  } else if (msg.type === 'OPEN_SIDEBAR') {
    const call = msg.call
      ? { camera: msg.call.camera === true, mic: msg.call.mic === true }
      : undefined;
    void openSidebar(call);
  } else if (msg.type === 'CLOSE_SIDEBAR') {
    closeSidebars();
  } else if (msg.type === 'FORGET_ROOM') {
    // The tab that says so has left; it is about to navigate away, but is not
    // a room surface from this moment either way.
    roomBridgePorts.delete(port);
    forgetRoom(port.name === COMPANION_PORT);
  }
}

chrome.runtime.onConnect.addListener((port) => {
  const tabId = port.sender?.tab?.id;
  if (tabId === undefined) return;
  // Only our own content scripts can connect (no externally_connectable), but
  // say so explicitly rather than lean on the manifest staying that way.
  if (port.sender?.id !== chrome.runtime.id) return;

  if (port.name === BRIDGE_PORT || port.name === COMPANION_PORT) {
    const registry = port.name === BRIDGE_PORT ? bridgePorts : companionPorts;
    const key = frameKey(port);
    const origin = originOf(port);
    registry.set(key, port);

    void ready.then(() => {
      if (port.name === BRIDGE_PORT && !isTrustedOrigin(origin) && port.sender?.frameId === 0) {
        pendingOrigins.add(origin);
      }
      // A room tab opening is a room surface opening.
      updateBadge();
      // A companion appearing (or leaving) is what tells the room tab to stand
      // down (or come back), so both edges have to be announced.
      if (port.name === COMPANION_PORT) {
        refreshActivePlayer();
        broadcastState();
      }
    });

    // Chained on `ready` in arrival order: a message that woke the worker must
    // not be judged before the allowed origins and the room are loaded.
    port.onMessage.addListener((msg: PortMessage) => {
      void ready.then(() => onPagePortMessage(port, msg));
    });

    port.onDisconnect.addListener(() => {
      void ready.then(() => {
        const wasSurface =
          port.name === BRIDGE_PORT ? roomBridgePorts.delete(port) : isLiveCompanion(port);
        if (registry.get(key) === port) registry.delete(key);
        if (port.name === BRIDGE_PORT) prunePending(origin);
        updateBadge();
        // The room was open until just now: its offer runs from here.
        if (wasSurface) {
          // Written straight away: a worker woken later must count the grace
          // from this moment, not from a stamp up to a minute older.
          touchRoomSeen(true);
          pushRoomInfoToSidebars();
        }
        if (port.name === COMPANION_PORT) {
          refreshActivePlayer();
          broadcastState();
        }
      });
    });
    return;
  }

  if (port.name === SIDEBAR_PORT) {
    sidebarPorts.set(tabId, port);
    void ready.then(() => {
      // Tell it straight away what room it could open, so a page loaded after
      // the room was joined still shows its launcher - and dock it outright if
      // watch mode is on, which is how the sidebar survives a full page
      // navigation.
      const room = knownRoom();
      if (room) {
        port.postMessage({
          type: 'ROOM_INFO',
          payload: room,
          offerUntil: offerUntil(),
        } satisfies PortMessage);
        redock(port);
      }
      // A companion in this tab may only now count as live.
      refreshActivePlayer();
      broadcastState();
    });

    // The panel's own close and leave arrive this way too, from the script that
    // actually removes the frame. The room inside the frame says the same thing
    // through its bridge, but it is being torn down as it speaks and its
    // message does not always get out - and a close that never arrived left
    // watch mode on, so the panel the user had just closed came back on the
    // next page load.
    port.onMessage.addListener((msg: PortMessage) => {
      void ready.then(() => {
        if (sidebarPorts.get(tabId) !== port) return;
        if (msg.type === 'CLOSE_SIDEBAR') closeSidebars();
        else if (msg.type === 'FORGET_ROOM') forgetRoom(true);
      });
    });

    port.onDisconnect.addListener(() => {
      if (sidebarPorts.get(tabId) === port) sidebarPorts.delete(tabId);
      refreshActivePlayer();
      broadcastState();
    });
    return;
  }

  if (port.name === PLAYER_PORT) {
    // Only the top frame runs the player script; a reload's new document
    // replaces the old entry rather than sitting beside it.
    playerPorts.set(tabId, { port, platform: null, videoId: null, videoUrl: null, attachedSeq: 0 });

    port.onMessage.addListener((msg: PortMessage) => {
      const entry = playerPorts.get(tabId);
      if (!entry || entry.port !== port) return;

      if (msg.type === 'ADAPTER_ATTACHED') {
        if (!entry.platform) entry.attachedSeq = ++attachCounter;
        entry.platform = msg.payload.platform;
        entry.videoId = msg.payload.videoId;
        entry.videoUrl = msg.payload.videoUrl;
        refreshActivePlayer();
        broadcastState();
      } else if (msg.type === 'ADAPTER_LOST') {
        entry.platform = null;
        entry.videoId = null;
        entry.videoUrl = null;
        refreshActivePlayer();
        broadcastState();
      } else if (msg.type === 'SYNC_EVENT') {
        if (tabId !== activePlayerTab) return; // ignore non-active video tabs
        if (!isSyncEnvelope(msg.payload)) return;
        // Room pages only: an unvetted page must never learn what you watch.
        bridgePorts.forEach((bridge) => {
          if (isTrustedBridge(bridge)) bridge.postMessage(msg);
        });
        companionPorts.forEach((companion) => {
          if (isLiveCompanion(companion)) companion.postMessage(msg);
        });
      }
    });

    port.onDisconnect.addListener(() => {
      if (playerPorts.get(tabId)?.port !== port) return; // already replaced by a reload
      playerPorts.delete(tabId);
      refreshActivePlayer();
      broadcastState();
    });
  }
});

// One-shot messages, for contexts with no long-lived port (the popup only:
// content scripts always carry a tab, the popup never does).
chrome.runtime.onMessage.addListener((msg: PopupRequest, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || sender.tab) return;
  if (msg?.type === 'GET_STATE') {
    void ready.then(() =>
      sendResponse({
        ...currentState(),
        pendingOrigins: [...pendingOrigins],
      } satisfies PopupStatePayload)
    );
    return true; // response is async
  }
  if (msg?.type === 'OPEN_SIDEBAR') {
    void ready.then(() => openSidebar()).then((ok) => sendResponse({ ok }));
    return true;
  }
  if (msg?.type === 'APPROVE_ORIGIN' && typeof msg.origin === 'string') {
    void ready.then(() => {
      approveOrigin(msg.origin);
      sendResponse({ ok: true });
    });
    return true;
  }
});
