/**
 * Sidebar host - runs on the streaming site alongside the sync engine.
 *
 * Its job is purely spatial: take width away from the page and give it to a
 * SyncFlix panel docked on the right. The panel's contents are an iframe of the
 * site's /companion route, so the call, chat and reactions in it are the same
 * React code the room page runs - this script never renders room UI itself.
 *
 * ─── Why the page shrinks the way it does ───────────────────────────────────
 * Narrowing <html> alone isn't enough. A streaming page's player is
 * `position: fixed`, which sizes against the viewport, so it would keep its
 * full width and slide straight under the panel. A transform on <html> makes it
 * a containing block for fixed descendants, and the whole page - player
 * included - then respects the narrower box.
 *
 * That transform is skipped where an adapter asks for it to be - see
 * avoidRootTransform. It is not free: a transformed page is a composited page,
 * and Chrome will not put hardware-protected video through a composited layer,
 * so on a DRM platform it buys a fitted layout at the price of a black picture.
 *
 * ─── Why the panel is in the top layer ──────────────────────────────────────
 * That same transform, plus the `overflow-x: hidden` that keeps 100vw elements
 * from bleeding out, would capture and clip anything we put inside the page.
 * A `popover` renders in the top layer instead: viewport-positioned, immune to
 * ancestor transforms and clipping, above every z-index on the page, and - as
 * `manual` rather than `auto` - non-modal, so the page stays interactive. It is
 * also the only way to sit above a fullscreen video, since a popover shown
 * after the fullscreen element enters the top layer stacks on top of it.
 */

import { adapterForHost } from './adapters/index';
import {
  COMPANION_SOURCE,
  SIDEBAR_HOST_SOURCE,
  SIDEBAR_PORT,
  type CallHandoff,
  type PortMessage,
  type RoomInfo,
} from './messages';

/**
 * Same registry the sync engine uses, consulted here only for `dockedCss` - how
 * this platform's player has to be pinned once the page gets narrower.
 */
const adapter = adapterForHost(location.hostname);

const RECONNECT_DELAY_MS = 1000;
const WIDTH_KEY = 'syncflix_sidebar_width';
const DEFAULT_WIDTH = 380;
const MIN_WIDTH = 300;
const MAX_WIDTH = 640;
/** Never take so much that the video is left a sliver, on a small screen. */
const MAX_WIDTH_FRACTION = 0.55;

const DOCKED_CLASS = 'syncflix-docked';
const WIDTH_VAR = '--syncflix-sidebar-width';

type Mode = 'hidden' | 'docked' | 'collapsed';

let mode: Mode = 'hidden';
let roomInfo: RoomInfo | null = null;
let width = DEFAULT_WIDTH;
/**
 * A call to resume, for the next frame we build and that frame only.
 *
 * Consumed by companionUrl() and dropped there. It belongs to the request that
 * carried it: a page navigation re-docks from the stored room alone, and
 * reopening a camera then - a different episode, possibly hours later - is
 * exactly what nobody asked for.
 */
let pendingCall: CallHandoff | null = null;

/**
 * The launcher pill's lifetime on this page. The worker says when the offer
 * ends (the room tab closed and nothing replaced it); the page keeps the timer
 * itself, because by then the worker may well be asleep.
 */
let offerTimer: number | null = null;
/** Room code the user dismissed the pill for, on this page. */
let dismissedCode: string | null = null;

function setOfferDeadline(until: number | null | undefined): void {
  if (offerTimer !== null) window.clearTimeout(offerTimer);
  offerTimer = null;
  if (typeof until !== 'number') return;
  const endOffer = () => {
    offerTimer = null;
    // A docked or collapsed panel is itself a live room surface; only a bare
    // launcher goes.
    if (mode !== 'hidden') return;
    roomInfo = null;
    render();
  };
  const left = until - Date.now();
  if (left <= 0) endOffer();
  else offerTimer = window.setTimeout(endOffer, left);
}

// ─── Port to the service worker ──────────────────────────────────────────────

let port: chrome.runtime.Port | null = null;

/**
 * True once the extension has been reloaded or updated underneath this page.
 *
 * Chrome does not re-inject content scripts into tabs that are already open, so
 * from that moment this script and the sync engine beside it are talking to
 * nobody, and nothing but a page reload brings them back. The room in the panel
 * keeps working - it has its own connection - which is exactly what makes this
 * confusing: chat and the call carry on while the video quietly stops following
 * the room. So it is said out loud rather than left to be noticed.
 */
let orphaned = false;

/** True while the extension that injected this script is still the installed one. */
function extensionAlive(): boolean {
  try {
    return Boolean(chrome.runtime?.id);
  } catch {
    return false;
  }
}

function markOrphaned(): void {
  if (orphaned) return;
  orphaned = true;
  // Only pages with a room on them get told (render draws nothing otherwise):
  // a tab that was just somebody watching YouTube has nothing to reload for.
  render();
}

function connect(): void {
  try {
    port = chrome.runtime.connect({ name: SIDEBAR_PORT });
  } catch {
    port = null; // orphaned after an extension reload
    markOrphaned();
    return;
  }

  port.onMessage.addListener((msg: PortMessage) => {
    if (msg.type === 'ROOM_INFO') {
      const changed = roomInfo?.code !== msg.payload.code || roomInfo?.userId !== msg.payload.userId;
      roomInfo = msg.payload;
      if (changed) dismissedCode = null;
      setOfferDeadline(msg.offerUntil);
      // A different room (or a different person) in the same tab means the
      // frame we're showing belongs to someone else's session.
      if (changed && mode !== 'hidden') dock(true);
      else render();
    } else if (msg.type === 'OPEN_SIDEBAR') {
      if (msg.payload) roomInfo = msg.payload;
      setOfferDeadline(null);
      pendingCall = msg.call ?? null;
      dock(false);
    } else if (msg.type === 'CLOSE_SIDEBAR') {
      undock();
    } else if (msg.type === 'TOGGLE_SIDEBAR') {
      if (mode === 'docked') collapse();
      else if (mode === 'collapsed') expand();
      else dock(false);
    } else if (msg.type === 'FORGET_ROOM') {
      // The room is over for this user: no panel, and no launcher offering it.
      roomInfo = null;
      setOfferDeadline(null);
      undock();
    }
  });

  port.onDisconnect.addListener(() => {
    port = null;
    if (!extensionAlive()) {
      markOrphaned();
      return;
    }
    window.setTimeout(connect, RECONNECT_DELAY_MS);
  });
}

// ─── Shrinking the page ──────────────────────────────────────────────────────

let shrinkStyle: HTMLStyleElement | null = null;

function installShrinkStyle(): void {
  if (shrinkStyle?.isConnected) return;
  shrinkStyle = document.createElement('style');
  // Left off where the platform can't afford it - see avoidRootTransform. The
  // narrowing above is the part that always applies; the transform only ever
  // existed to catch fixed-position players.
  const rootTransform = adapter?.avoidRootTransform
    ? ''
    : `
      /* Containing block for the page's fixed-position player. See header. */
      transform: translateX(0) !important;
      transform-origin: 0 0 !important;`;

  shrinkStyle.textContent = `
    html.${DOCKED_CLASS} {
      width: calc(100% - var(${WIDTH_VAR}, ${DEFAULT_WIDTH}px)) !important;
      max-width: calc(100% - var(${WIDTH_VAR}, ${DEFAULT_WIDTH}px)) !important;
      min-width: 0 !important;
      overflow-x: hidden !important;${rootTransform}
    }
    html.${DOCKED_CLASS} body {
      max-width: 100% !important;
    }
  `;
  document.documentElement.appendChild(shrinkStyle);
}

/**
 * The platform's own rules, present only while docked.
 *
 * Inserting and removing the whole sheet rather than gating every rule on the
 * docked class is what lets an adapter write plain selectors against its own
 * DOM, with no knowledge of this script's internals.
 */
let dockStyle: HTMLStyleElement | null = null;

function applyShrink(on: boolean): void {
  const root = document.documentElement;
  if (on) {
    installShrinkStyle();
    root.style.setProperty(WIDTH_VAR, `${width}px`);
    root.classList.add(DOCKED_CLASS);
    if (adapter?.dockedCss && !dockStyle?.isConnected) {
      dockStyle = document.createElement('style');
      dockStyle.textContent = adapter.dockedCss;
      root.appendChild(dockStyle);
    }
  } else {
    root.classList.remove(DOCKED_CLASS);
    root.style.removeProperty(WIDTH_VAR);
    dockStyle?.remove();
    dockStyle = null;
  }
  // Players that measure themselves in JS only do so on a resize. The document
  // changing width isn't one, so say it out loud - harmless where the layout is
  // pure CSS, and the difference between a fitted and a cropped picture where
  // it isn't.
  requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
}

/** Keeps the panel and the page's missing slice the same size, mid-drag. */
function setWidth(next: number): void {
  const ceiling = Math.min(MAX_WIDTH, Math.round(window.innerWidth * MAX_WIDTH_FRACTION));
  width = Math.round(Math.max(MIN_WIDTH, Math.min(ceiling, next)));
  document.documentElement.style.setProperty(WIDTH_VAR, `${width}px`);
  if (panel) panel.style.width = `${width}px`;
}

// ─── The panel ───────────────────────────────────────────────────────────────

let host: HTMLElement | null = null;
let shadow: ShadowRoot | null = null;
let panel: HTMLElement | null = null;
let pill: HTMLButtonElement | null = null;
let launcher: HTMLElement | null = null;
let frame: HTMLIFrameElement | null = null;
let notice: HTMLElement | null = null;
/** Covers the frame from the moment it is pointed at the room until the room answers. */
let veil: HTMLElement | null = null;
/** The "reload this page" chip - see `orphaned`. */
let stale: HTMLElement | null = null;

/**
 * Chat messages waiting in the panel, as the room in the frame last reported
 * them. Shown on the pill while the panel is collapsed: that is the one state
 * in which the room has no other way to say anything arrived.
 */
let unread = { count: 0, mentions: 0 };

/** Width of the resize grip, which the veil has to leave uncovered. */
const GRIP_PX = 7;
/** How far one arrow-key press on the grip moves the panel's edge. */
const KEY_RESIZE_STEP_PX = 24;
/** The launcher fades out once the pointer has been still this long. */
const LAUNCHER_IDLE_MS = 3500;

/**
 * How long the room has to appear in the frame before we call it a failure.
 *
 * An iframe gives us nothing to listen to here: `onload` fires for Chrome's own
 * error page just as happily as for a room, and `onerror` never fires for a
 * navigation that was refused. The only honest signal is the room itself saying
 * it is running - see SIDEBAR_READY - so this is how long we wait for it.
 * Generous, because a cold Next.js dev build genuinely can take several
 * seconds, and the cost of waiting too long is only a blank panel a moment
 * longer than necessary.
 */
const FRAME_READY_TIMEOUT_MS = 12000;

let frameReady = false;
let frameFailed = false;
let readyTimer: number | null = null;

/** True where the top layer is available; below that we fall back to z-index. */
const popoverSupported =
  typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function';

const HOST_STYLE = `
  * { box-sizing: border-box; }

  /* The shadow boundary already blocks the page's *selectors*; what still gets
     through is inheritance - a streaming site's font, colour, direction and
     line-height would all land on us. Resetting the two top-level children
     stops it there. Deliberately not on :host: a rule there would outrank the
     UA stylesheet that hides a closed popover, and the panel could never be
     put away. */
  .panel, .launcher, .pill, .dismiss, .stale {
    all: initial;
    box-sizing: border-box;
    font-family: ui-sans-serif, system-ui, 'Segoe UI', sans-serif;
    color: #e7e7ec;
  }

  .panel {
    position: absolute;
    inset-block: 0;
    inset-inline-end: 0;
    display: flex;
    background: #0a0a0f;
    border-inline-start: 1px solid rgba(255, 255, 255, 0.1);
    box-shadow: -18px 0 40px rgba(0, 0, 0, 0.45);
    pointer-events: auto;
    transform: translateX(100%);
    transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .panel.open { transform: translateX(0); }
  /* Off-screen rather than removed: collapsing must not drop you out of the
     call, so the frame keeps running with its audio and connections intact. */
  .panel.away { transform: translateX(100%); pointer-events: none; }
  /* Its shadow is cast leftwards, so a panel parked off-screen still laid a
     grey strip down the page's right edge. */
  .panel:not(.open) { box-shadow: none; }

  .grip {
    flex: none;
    inline-size: 7px;
    cursor: col-resize;
    background: transparent;
    border-inline-end: 1px solid transparent;
    transition: background 120ms ease;
  }
  .grip:hover, .grip.dragging, .grip:focus-visible { background: rgba(110, 231, 183, 0.35); }
  .grip:focus-visible { outline: none; }

  /* What the panel shows while the room is on its way. A frame that has not
     painted yet is a flat black column, which for the second or two a cold
     load takes reads as "it broke" - this says it is coming. Laid over the
     frame rather than swapped with it, so the room is already painted
     underneath by the time this fades. */
  .veil {
    position: absolute;
    inset-block: 0;
    inset-inline: ${GRIP_PX}px 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 14px;
    background: #0a0a0f;
    font-size: 12px;
    color: #8b8b96;
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
    transition: opacity 220ms ease, visibility 0s linear 220ms;
  }
  .veil.show {
    opacity: 1;
    visibility: visible;
    pointer-events: auto;
    transition: none;
  }
  .veil svg { inline-size: 34px; block-size: 34px; display: block; }
  .veil .bar {
    position: relative;
    inline-size: 96px;
    block-size: 2px;
    border-radius: 2px;
    background: rgba(255, 255, 255, 0.08);
    overflow: hidden;
  }
  .veil .bar::after {
    content: '';
    position: absolute;
    inset-block: 0;
    inline-size: 40%;
    border-radius: 2px;
    background: #6ee7b7;
    animation: veil-slide 1.1s ease-in-out infinite;
  }
  @keyframes veil-slide {
    from { transform: translateX(-100%); }
    to { transform: translateX(250%); }
  }

  .frame {
    flex: 1;
    border: 0;
    inline-size: 100%;
    block-size: 100%;
    background: #0a0a0f;
    color-scheme: dark;
  }
  .dragging .frame { pointer-events: none; }

  /* Shown in place of the frame when the room never loaded. Same column, so
     the panel keeps its shape rather than collapsing to nothing. */
  .notice {
    flex: 1;
    display: none;
    flex-direction: column;
    gap: 10px;
    padding: 18px 16px;
    overflow-y: auto;
    font-size: 12.5px;
    line-height: 1.5;
    color: #b6b6c0;
  }
  .notice.show { display: flex; }
  .notice h2 {
    margin: 0;
    font-size: 13.5px;
    font-weight: 700;
    color: #e7e7ec;
  }
  .notice p { margin: 0; }
  .notice code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    color: #e7e7ec;
    word-break: break-all;
  }
  .notice .row { display: flex; gap: 8px; margin-top: 2px; }
  .notice button {
    all: unset;
    padding: 7px 12px;
    border-radius: 8px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    font-size: 12px;
    font-weight: 600;
    color: #e7e7ec;
    cursor: pointer;
  }
  .notice button:hover { border-color: rgba(110, 231, 183, 0.5); }
  .notice button.primary {
    background: #6ee7b7;
    border-color: #6ee7b7;
    color: #06281c;
  }

  .launcher {
    position: absolute;
    /* Clear of a player's control bar. The bottom corner is where every
       player keeps its fullscreen button, and on a page (or a fullscreen
       video) the player fills, a pill resting in that corner sat on top of
       it - and came back on top of it with every move of the mouse, which is
       exactly when someone is reaching for the controls. */
    inset-block-end: clamp(128px, 16vh, 176px);
    inset-inline-end: 22px;
    display: none;
    align-items: center;
    gap: 6px;
    pointer-events: auto;
    transition: opacity 260ms ease;
  }
  .launcher.show { display: inline-flex; }
  /* Steps aside the way a player's own controls do: gone once the pointer has
     been still for a moment, back the instant it moves. A button parked over
     the corner of a film for its whole length is a watermark. It stays put
     while it has something to say (unread messages), while the pointer is on
     it, and while it holds keyboard focus. */
  .launcher.idle:not(.unread):not(:hover):not(:focus-within) {
    opacity: 0;
    pointer-events: none;
  }
  .launcher.idle:not(.unread):not(:hover):not(:focus-within) * {
    pointer-events: none !important;
  }
  .dismiss {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    inline-size: 26px;
    block-size: 26px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    background: rgba(10, 10, 15, 0.92);
    color: #8b8b96;
    cursor: pointer;
    opacity: 0;
    transition: opacity 140ms ease, color 140ms ease;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
  }
  .dismiss svg { inline-size: 12px; block-size: 12px; display: block; }
  .dismiss:hover { color: #e7e7ec; }
  .launcher:hover .dismiss, .dismiss:focus-visible { opacity: 1; }
  @media (hover: none) { .dismiss { opacity: 1; } }
  .launcher.collapsed .dismiss { display: none; }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 9px 14px 9px 11px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 999px;
    background: rgba(10, 10, 15, 0.92);
    backdrop-filter: blur(8px);
    color: #e7e7ec;
    font-size: 12.5px;
    font-weight: 600;
    letter-spacing: -0.01em;
    cursor: pointer;
    pointer-events: auto;
    box-shadow: 0 8px 26px rgba(0, 0, 0, 0.5);
  }
  .pill:hover { border-color: rgba(110, 231, 183, 0.5); }
  .pill svg { inline-size: 17px; block-size: 17px; display: block; flex: none; }
  .pill .code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    color: #8b8b96;
    letter-spacing: 0.06em;
  }
  .pill:focus-visible, .dismiss:focus-visible {
    outline: 2px solid #6ee7b7;
    outline-offset: 2px;
  }
  .pill .badge {
    min-inline-size: 18px;
    block-size: 18px;
    padding-inline: 5px;
    border-radius: 999px;
    background: #6ee7b7;
    color: #06281c;
    font-size: 10.5px;
    font-weight: 700;
    line-height: 18px;
    text-align: center;
    font-variant-numeric: tabular-nums;
    animation: badge-pop 220ms cubic-bezier(0.34, 1.56, 0.64, 1);
  }
  /* Someone used your name: the same warmer colour the room gives a ping. */
  .pill .badge.mention { background: #facc15; color: #2a2203; }
  @keyframes badge-pop {
    from { transform: scale(0.4); opacity: 0; }
    to { transform: scale(1); opacity: 1; }
  }

  .stale {
    position: absolute;
    inset-block-end: 22px;
    inset-inline-start: 22px;
    display: none;
    align-items: center;
    gap: 10px;
    max-inline-size: min(420px, calc(100vw - 44px));
    padding: 10px 10px 10px 14px;
    border: 1px solid rgba(250, 204, 21, 0.4);
    border-radius: 12px;
    background: rgba(10, 10, 15, 0.96);
    box-shadow: 0 8px 26px rgba(0, 0, 0, 0.5);
    font-size: 12px;
    line-height: 1.4;
    pointer-events: auto;
  }
  .stale.show { display: flex; }
  .stale button {
    all: unset;
    flex: none;
    padding: 6px 11px;
    border-radius: 8px;
    background: #6ee7b7;
    color: #06281c;
    font-size: 11.5px;
    font-weight: 700;
    cursor: pointer;
  }
  .stale button:focus-visible { outline: 2px solid #e7e7ec; outline-offset: 2px; }

  @media (prefers-reduced-motion: reduce) {
    .panel, .launcher, .veil { transition: none; }
    .veil .bar::after, .pill .badge { animation: none; }
  }
`;

const LOGO_SVG = `
  <svg viewBox="0 0 40 40" fill="none" aria-hidden="true">
    <polygon points="4,8 4,32 22,20" fill="#6ee7b7" />
    <polygon points="14,8 14,32 32,20" fill="#6ee7b7" opacity="0.35" />
  </svg>
`;

function ensureHost(): void {
  if (host?.isConnected) return;

  host = document.createElement('div');
  host.id = 'syncflix-sidebar-root';
  // The host spans the viewport and is click-through; only its children take
  // pointer events, so the page underneath stays fully usable.
  host.style.cssText =
    'position:fixed;inset:0;margin:0;padding:0;border:0;background:transparent;' +
    'pointer-events:none;overflow:visible;width:auto;height:auto;max-width:none;max-height:none;';
  if (popoverSupported) host.setAttribute('popover', 'manual');
  else host.style.zIndex = '2147483647';

  shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = HOST_STYLE;

  panel = document.createElement('aside');
  panel.className = 'panel';
  panel.style.width = `${width}px`;

  const grip = document.createElement('div');
  grip.className = 'grip';
  grip.title = 'Drag to resize - double-click to reset';
  // A separator the keyboard can reach: the arrow keys move the edge, so the
  // panel can be sized without a pointer at all.
  grip.tabIndex = 0;
  grip.setAttribute('role', 'separator');
  grip.setAttribute('aria-orientation', 'vertical');
  grip.setAttribute('aria-label', 'Resize the SyncFlix sidebar');
  attachResize(grip);

  notice = document.createElement('div');
  notice.className = 'notice';

  veil = document.createElement('div');
  veil.className = 'veil';
  veil.setAttribute('role', 'status');
  veil.innerHTML = `${LOGO_SVG}<div class="bar"></div><span>Opening your room…</span>`;

  panel.append(grip, notice, veil);

  stale = document.createElement('div');
  stale.className = 'stale';
  stale.setAttribute('role', 'alert');
  const staleText = document.createElement('span');
  staleText.textContent =
    'SyncFlix was updated. Reload this page to keep your video in sync with the room.';
  const staleBtn = document.createElement('button');
  staleBtn.type = 'button';
  staleBtn.textContent = 'Reload';
  staleBtn.addEventListener('click', () => window.location.reload());
  stale.append(staleText, staleBtn);

  launcher = document.createElement('div');
  launcher.className = 'launcher';

  pill = document.createElement('button');
  pill.className = 'pill';
  pill.type = 'button';
  pill.addEventListener('click', () => {
    if (mode === 'collapsed') expand();
    else dock(false);
  });

  // Not watching together this time: put the offer away on this page. A
  // collapsed panel can't be dismissed this way - it's a live call, and the
  // pill is the only way back to it.
  const dismiss = document.createElement('button');
  dismiss.className = 'dismiss';
  dismiss.type = 'button';
  dismiss.title = 'Hide';
  dismiss.setAttribute('aria-label', 'Hide the SyncFlix button on this page');
  dismiss.innerHTML =
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  dismiss.addEventListener('click', () => {
    dismissedCode = roomInfo?.code ?? null;
    render();
  });

  launcher.append(pill, dismiss);
  shadow.append(style, panel, launcher, stale);
  // Appended to <html>, not <body>: a streaming SPA re-rendering its body must
  // not take the sidebar (and the live call inside it) down with it.
  document.documentElement.appendChild(host);
  if (popoverSupported) {
    try {
      host.showPopover();
    } catch {
      // Already open, or the element was disconnected mid-call. Harmless.
    }
  }
}

/** Puts the panel above a video that has just gone fullscreen. */
function restackAboveFullscreen(): void {
  if (!popoverSupported || !host?.isConnected || mode === 'hidden') return;
  try {
    host.hidePopover();
    host.showPopover();
  } catch {
    // Nothing to restack.
  }
}

/**
 * True while the panel is collapsed because a video took the whole screen, and
 * is owed back when it gives the screen up.
 *
 * A fullscreen player cannot be fitted beside the panel. It leaves the
 * document's box for the top layer, where the browser's own stylesheet sizes it
 * to the screen with `!important` rules that outrank anything a page or an
 * extension can write - an earlier version of this file set a narrower width on
 * the element and it simply never applied. So a docked panel sat on top of the
 * right-hand side of the picture and of the player's own controls, the exit
 * from fullscreen among them.
 *
 * Fullscreen means "give the video the screen", so the panel takes the hint:
 * it steps aside to its pill (the room and the call keep running, and the pill
 * carries the unread count), and comes back by itself when fullscreen ends.
 * Asking for it during fullscreen - the pill, or the shortcut - lays it over
 * the video, which is then the user's choice rather than something in the way.
 */
let asideForFullscreen = false;

function attachResize(grip: HTMLElement): void {
  let startX = 0;
  let startWidth = 0;

  grip.addEventListener('pointerdown', (e: PointerEvent) => {
    if (mode !== 'docked') return;
    e.preventDefault();
    startX = e.clientX;
    startWidth = width;
    // Capture, so the drag survives the pointer crossing the iframe - which
    // would otherwise swallow every subsequent move event.
    grip.setPointerCapture(e.pointerId);
    grip.classList.add('dragging');
    panel?.classList.add('dragging');
  });

  grip.addEventListener('pointermove', (e: PointerEvent) => {
    if (!grip.hasPointerCapture(e.pointerId)) return;
    setWidth(startWidth + (startX - e.clientX));
  });

  /** A resize has settled: remember it, and let the player re-measure. */
  const commit = () => {
    saveWidth();
    // Same reason as applyShrink: a JS-sized player needs telling that the
    // space it has just changed.
    window.dispatchEvent(new Event('resize'));
  };

  const end = (e: PointerEvent) => {
    if (!grip.hasPointerCapture(e.pointerId)) return;
    grip.releasePointerCapture(e.pointerId);
    grip.classList.remove('dragging');
    panel?.classList.remove('dragging');
    commit();
  };
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);

  // Back to the size it shipped with, for a panel dragged somewhere awkward.
  grip.addEventListener('dblclick', () => {
    if (mode !== 'docked') return;
    setWidth(DEFAULT_WIDTH);
    commit();
  });

  grip.addEventListener('keydown', (e: KeyboardEvent) => {
    if (mode !== 'docked') return;
    // The panel is on the right, so its free edge moves left to grow.
    const step =
      e.key === 'ArrowLeft' ? KEY_RESIZE_STEP_PX : e.key === 'ArrowRight' ? -KEY_RESIZE_STEP_PX : 0;
    if (step === 0) return;
    e.preventDefault();
    // Keeps the key from reaching the page, where the arrows seek the video.
    e.stopPropagation();
    setWidth(width + step);
    commit();
  });
}

function saveWidth(): void {
  try {
    void chrome.storage.local.set({ [WIDTH_KEY]: width })?.catch?.(() => undefined);
  } catch {
    // The extension was reloaded underneath us; there is nowhere to save to.
  }
}

/** The room URL the frame runs, or null if we don't have enough to build one. */
function companionUrl(): string | null {
  if (!roomInfo) return null;
  let base: URL;
  try {
    base = new URL('/companion', roomInfo.origin);
  } catch {
    return null;
  }
  if (base.protocol !== 'https:' && base.protocol !== 'http:') return null;
  base.searchParams.set('code', roomInfo.code);
  base.searchParams.set('uid', roomInfo.userId);
  base.searchParams.set('name', roomInfo.username);
  base.searchParams.set('role', roomInfo.role);
  if (pendingCall) {
    base.searchParams.set('call', '1');
    base.searchParams.set('cam', pendingCall.camera ? '1' : '0');
    base.searchParams.set('mic', pendingCall.mic ? '1' : '0');
  }
  return base.toString();
}

/**
 * Mount the frame, once. Re-pointing an existing iframe would reload it, which
 * on a live call means renegotiating every peer connection - so the URL is only
 * ever set on a frame we just created.
 */
function ensureFrame(): boolean {
  const url = companionUrl();
  if (!url || !panel || !roomInfo) return false;
  // Whose seat in which room - and nothing else. This used to compare the whole
  // URL, which also carries things that change without the seat changing: the
  // one-shot call handoff, the role, the display name. Every re-dock request
  // for a panel that was already up - and the worker sends one each time Chrome
  // recycles it - then found a "different" URL, threw the running frame away
  // and built a new one: the room reconnected and the call was dropped, every
  // few minutes, for anyone who had docked while on a call.
  const seat = `${roomInfo.origin}\n${roomInfo.code}\n${roomInfo.userId}`;
  if (frame?.isConnected && frame.dataset.seat === seat) return true;

  frame?.remove();
  armReadyWatch();
  frame = document.createElement('iframe');
  frame.className = 'frame';
  frame.dataset.seat = seat;
  // Delegated explicitly: without this the call has no camera or mic, since a
  // cross-origin frame gets neither by default. Chrome will attribute the
  // prompt to the streaming site - the companion UI says so.
  //
  // `local-network-access` is what lets this frame reach a room served from
  // localhost or a LAN address (Chrome 142+ gates public→local requests, and a
  // frame is blocked even where the top-level site holds the permission unless
  // the embedder delegates it here). Unknown tokens are ignored, so it costs
  // nothing on browsers without the policy, and nothing at all in production
  // where the room is a public https origin.
  frame.allow =
    'camera; microphone; display-capture; autoplay; clipboard-write; fullscreen; picture-in-picture; local-network-access';
  // The room gets the streaming site's origin and nothing more - not the full
  // URL of what is being watched - and that origin stays readable to the
  // frame, which checks it before acting as the docked panel.
  frame.referrerPolicy = 'origin';
  frame.src = url;
  panel.appendChild(frame);
  return true;
}

/**
 * A hostname the browser treats as local, which is the one thing a streaming
 * site is flatly not allowed to reach.
 *
 * Chrome's Local Network Access gate refuses any request from a public page to
 * a local address, and a frame is refused with it - so a room served from a dev
 * server is unreachable from netflix.com no matter what the extension does. It
 * is worth naming, because the alternative is a blank panel that looks like the
 * call is broken when the room is simply somewhere the page cannot go.
 */
function isLocalHostname(hostname: string): boolean {
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true;
  if (hostname === '::1' || hostname === '[::1]') return true;
  if (hostname.endsWith('.local')) return true;
  const v4 = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!v4) return false;
  const [a, b] = [Number(v4[1]), Number(v4[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/** Stop waiting on a frame - it arrived, or it never will. */
function clearReadyWatch(): void {
  if (readyTimer === null) return;
  window.clearTimeout(readyTimer);
  readyTimer = null;
}

/** Start the clock on a frame we have just pointed at the room. */
function armReadyWatch(): void {
  clearReadyWatch();
  frameReady = false;
  frameFailed = false;
  readyTimer = window.setTimeout(() => {
    readyTimer = null;
    if (frameReady) return;
    frameFailed = true;
    render();
  }, FRAME_READY_TIMEOUT_MS);
}

/**
 * What the panel says when the room never came up.
 *
 * Chrome renders a refused frame as a bare grey box with a broken-page glyph,
 * which reads as "the call is broken" rather than "this page was not allowed to
 * load". Since the most common cause is knowable from the URL alone, say which
 * one it is rather than leaving someone to guess.
 */
function renderNotice(): void {
  if (!notice) return;
  const origin = roomInfo?.origin ?? '';
  let url: URL | null = null;
  try {
    url = new URL(origin);
  } catch {
    url = null;
  }
  const shown = `<code>${escapeHtml(origin)}</code>`;
  let cause: string;
  if (url && isLocalHostname(url.hostname)) {
    cause = `This page can't reach ${shown}. Chrome refuses any request from a site like this one to a local address, and the panel is such a request. Serve the room from a public https address - a dev tunnel is enough - and dock it again.`;
  } else if (url?.protocol === 'http:' && location.protocol === 'https:') {
    cause = `This page can't load ${shown}. A secure page is not allowed to embed one served over plain http. Serve the room over https and dock it again.`;
  } else {
    cause = `The room at ${shown} didn't load here. It may be down, or refusing to be framed by this site. Your room tab still works.`;
  }

  notice.innerHTML = `
    <h2>The room panel couldn't load</h2>
    <p>${cause}</p>
    <div class="row">
      <button type="button" class="primary" data-act="retry">Try again</button>
      <button type="button" data-act="close">Close panel</button>
    </div>
  `;
  notice.querySelector('[data-act="retry"]')?.addEventListener('click', () => dock(true));
  notice.querySelector('[data-act="close"]')?.addEventListener('click', () => {
    undock();
    port?.postMessage({ type: 'CLOSE_SIDEBAR' } satisfies PortMessage);
  });
}

// ─── Modes ───────────────────────────────────────────────────────────────────

function dock(remount: boolean): void {
  if (!roomInfo) return;
  ensureHost();
  if (remount) {
    frame?.remove();
    frame = null;
  }
  const built = ensureFrame();
  // Spent either way: a resume that couldn't be delivered now is stale by the
  // time anything else docks, and must not be left lying around to fire then.
  pendingCall = null;
  if (!built) {
    render(); // still worth leaving the launcher up rather than nothing at all
    return;
  }
  mode = 'docked';
  applyShrink(true);
  render();
}

/** Slide the panel away but keep the call alive. The pill brings it back. */
function collapse(): void {
  if (mode !== 'docked') return;
  mode = 'collapsed';
  applyShrink(false);
  render();
  tellFrameVisibility();
  // Just put there by the user's own click: give it its full few seconds on
  // screen before it fades, so where the panel went is not a mystery.
  wakeLauncher(true);
}

function expand(): void {
  if (mode !== 'collapsed') return;
  // Brought back by hand (or by fullscreen ending): either way there is no
  // longer a collapse we owe an automatic undo for.
  asideForFullscreen = false;
  mode = 'docked';
  applyShrink(true);
  render();
  tellFrameVisibility();
}

/** Full teardown: the frame goes, which is what actually leaves the room. */
function undock(): void {
  mode = 'hidden';
  asideForFullscreen = false;
  applyShrink(false);
  clearReadyWatch();
  frameReady = false;
  frameFailed = false;
  unread = { count: 0, mentions: 0 };
  frame?.remove();
  frame = null;
  render();
}

/**
 * Tell the room in the frame whether anyone can see it.
 *
 * A collapsed panel is slid off screen but still running, and from inside it
 * nothing has changed: the document is visible and the chat tab is still the
 * selected one. Unless it is told, it goes on treating every message as read
 * the moment it arrives, and the pill out here has no count to show.
 */
function tellFrameVisibility(): void {
  const target = frame?.contentWindow;
  if (!target || !roomInfo) return;
  let origin: string;
  try {
    origin = new URL(roomInfo.origin).origin;
  } catch {
    return;
  }
  target.postMessage(
    { source: SIDEBAR_HOST_SOURCE, type: 'SIDEBAR_VISIBILITY', visible: mode === 'docked' },
    origin
  );
}

// ─── The launcher stepping aside ─────────────────────────────────────────────

let idleTimer: number | null = null;
let lastWakeAt = 0;

/**
 * The pointer moved (or the launcher just appeared): show it, and start the
 * clock on hiding it again. Called on every pointer move while a launcher is
 * up, so all but one call in each half second does nothing at all.
 */
function wakeLauncher(force = false): void {
  if (!launcher) return;
  const now = Date.now();
  if (!force && now - lastWakeAt < 500) return;
  lastWakeAt = now;
  launcher.classList.remove('idle');
  if (idleTimer !== null) window.clearTimeout(idleTimer);
  idleTimer = window.setTimeout(() => {
    idleTimer = null;
    launcher?.classList.add('idle');
  }, LAUNCHER_IDLE_MS);
}

function onPointerActivity(): void {
  if (mode === 'docked' || !launcher?.classList.contains('show')) return;
  wakeLauncher();
}
// Capture phase, so a player that stops propagation on its own surface (they
// do, to drive their controls) can't keep the launcher from waking over it.
document.addEventListener('pointermove', onPointerActivity, { capture: true, passive: true });
document.addEventListener('pointerdown', onPointerActivity, { capture: true, passive: true });


function render(): void {
  // Nothing to show and nothing to offer - don't hold a host element on the page.
  if (mode === 'hidden' && !roomInfo) {
    if (host?.isConnected) {
      if (popoverSupported) {
        try {
          host.hidePopover();
        } catch {
          // Already hidden.
        }
      }
      host.remove();
      host = null;
      shadow = null;
      panel = null;
      pill = null;
      launcher = null;
      frame = null;
      notice = null;
      veil = null;
      stale = null;
    }
    return;
  }

  ensureHost();
  if (!panel || !pill || !launcher) return;

  panel.classList.toggle('open', mode === 'docked');
  panel.classList.toggle('away', mode !== 'docked');
  panel.style.width = `${width}px`;

  // A frame that never loaded is left in place but hidden: Chrome's own error
  // page is no use to anyone, and keeping the element means "Try again" is a
  // reload rather than a rebuild.
  if (frame) frame.style.display = frameFailed ? 'none' : '';
  if (notice) {
    notice.classList.toggle('show', frameFailed);
    if (frameFailed) renderNotice();
  }
  // Up from the moment a frame is pointed at the room until the room answers
  // (or is given up on, at which point the notice takes over).
  veil?.classList.toggle('show', frame !== null && !frameReady && !frameFailed);
  stale?.classList.toggle('show', orphaned);

  const showPill =
    mode !== 'docked' &&
    roomInfo !== null &&
    (mode === 'collapsed' || dismissedCode !== roomInfo.code);
  const wasShown = launcher.classList.contains('show');
  // Only a collapsed panel has messages to count: the bare offer has no room
  // running behind it.
  const badge = mode === 'collapsed' && unread.count > 0 ? unread : null;
  launcher.classList.toggle('show', showPill);
  launcher.classList.toggle('collapsed', mode === 'collapsed');
  launcher.classList.toggle('unread', badge !== null);
  if (showPill) {
    const label = mode === 'collapsed' ? 'Show SyncFlix' : 'Watch together';
    const count = badge
      ? `<span class="badge${badge.mentions > 0 ? ' mention' : ''}">${badge.count > 99 ? '99+' : badge.count}</span>`
      : '';
    const html = `${LOGO_SVG}<span>${label}</span><span class="code">${escapeHtml(roomInfo!.code)}</span>${count}`;
    // Rewritten only when it changes, so the badge's entrance plays once per
    // count rather than on every state push from the worker.
    if (pill.dataset.html !== html) {
      pill.dataset.html = html;
      pill.innerHTML = html;
    }
    pill.setAttribute(
      'aria-label',
      badge
        ? `${label}, room ${roomInfo!.code}, ${badge.count} unread ${badge.count === 1 ? 'message' : 'messages'}`
        : `${label}, room ${roomInfo!.code}`
    );
    if (!wasShown) wakeLauncher(true);
  }
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string
  );
}

// ─── Messages from the companion frame ───────────────────────────────────────
// The panel draws no chrome of its own beyond the resize grip, so its collapse
// and close controls live in the React UI and reach us this way.

interface CompanionMessage {
  source?: string;
  type?: 'SIDEBAR_COLLAPSE' | 'SIDEBAR_CLOSE' | 'SIDEBAR_READY' | 'SIDEBAR_UNREAD';
  /** SIDEBAR_CLOSE only: 1 when the user left the room, not just the panel. */
  left?: unknown;
  /** SIDEBAR_UNREAD only. */
  count?: unknown;
  mentions?: unknown;
}

/** A count off the wire: a whole number, never negative, never absurd. */
function readCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(9999, Math.max(0, Math.floor(value)))
    : 0;
}

window.addEventListener('message', (event: MessageEvent) => {
  // Only our own frame speaks for the panel - not another frame on the page
  // that happens to share the room's origin.
  if (!roomInfo || !frame || event.source !== frame.contentWindow) return;
  let roomOrigin: string;
  try {
    roomOrigin = new URL(roomInfo.origin).origin;
  } catch {
    return;
  }
  if (event.origin !== roomOrigin) return;
  const data = event.data as CompanionMessage | undefined;
  if (data?.source !== COMPANION_SOURCE) return;
  if (data.type === 'SIDEBAR_READY') {
    // The room is running in there. Nothing to warn about, and nothing left to
    // wait for. Said more than once by design - see onSidebarVisibility on the
    // page side - and answered each time with where the panel is.
    const changed = !frameReady || frameFailed;
    frameReady = true;
    frameFailed = false;
    clearReadyWatch();
    if (changed) render();
    tellFrameVisibility();
  } else if (data.type === 'SIDEBAR_UNREAD') {
    const next = { count: readCount(data.count), mentions: readCount(data.mentions) };
    if (next.count === unread.count && next.mentions === unread.mentions) return;
    unread = next;
    render();
  } else if (data.type === 'SIDEBAR_COLLAPSE') collapse();
  else if (data.type === 'SIDEBAR_CLOSE') {
    undock();
    // The worker is told as well, because closing the panel is what turns watch
    // mode off. Left on, it re-docks this page by itself on the next load or
    // worker restart - taking the room off whichever tab the user had gone back
    // to, call and all. (Its CLOSE_SIDEBAR reply reaches an already-undocked
    // page, which is a no-op.)
    //
    // A leave is passed on as one. The room says so itself through its bridge,
    // but from a frame that undock() has just removed, and that message loses
    // the race often enough to matter: the room stayed on offer, and the room
    // tab behind took it back.
    if (data.left === 1) {
      roomInfo = null;
      setOfferDeadline(null);
      render();
      port?.postMessage({ type: 'FORGET_ROOM' } satisfies PortMessage);
    } else {
      port?.postMessage({ type: 'CLOSE_SIDEBAR' } satisfies PortMessage);
    }
  }
});

function onFullscreenChange(): void {
  const el = document.fullscreenElement;
  // Our own frame going fullscreen (a call tile blown up) reports the shadow
  // host here. That is the panel taking the screen, not the video.
  if (el && el !== host) {
    if (mode === 'docked') {
      collapse();
      asideForFullscreen = true;
    }
  } else if (!el && asideForFullscreen) {
    asideForFullscreen = false;
    if (mode === 'collapsed') expand();
  }
  // A fullscreen element enters the top layer after us and would cover the
  // pill (or a panel the user asks for); re-showing the popover puts us back
  // on top of it.
  restackAboveFullscreen();
}
document.addEventListener('fullscreenchange', onFullscreenChange);
document.addEventListener('webkitfullscreenchange', onFullscreenChange);

// Re-clamp when the window changes size, so the panel can't end up wider than
// the ceiling a now-narrower window allows.
window.addEventListener('resize', () => {
  if (mode === 'docked') setWidth(width);
});

void chrome.storage.local
  .get(WIDTH_KEY)
  .then((stored) => {
    const saved = Number(stored?.[WIDTH_KEY]);
    if (Number.isFinite(saved) && saved > 0) width = saved;
    if (mode === 'docked') setWidth(width);
  })
  .catch(() => undefined);

connect();
