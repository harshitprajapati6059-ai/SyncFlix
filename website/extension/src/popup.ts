/**
 * Popup - status display, plus the one action that belongs here: docking the
 * room beside the video. The website is the control surface; the popup answers
 * "is the extension seeing a video right now, and for which room?".
 *
 * It stays live while it is open. It used to read the state once, so a popup
 * opened a moment before the video attached said "waiting" until it was closed
 * and opened again - which is exactly when someone is watching it to find out.
 */

import { TOGGLE_COMMAND, type PopupRequest, type PopupStatePayload } from './messages';

/** How often an open popup re-reads the state. */
const REFRESH_MS = 1000;

/** The key combination bound to the sidebar toggle, '' until read (or if unbound). */
let shortcut = '';

/**
 * Sites that loaded a room but aren't a known SyncFlix origin - a deploy
 * preview, a dev tunnel, or someone else's page. Each is listed by origin with
 * an explicit Allow: that is the only way such a site gets to drive playback.
 */
let pendingShown = '';
function renderPending(origins: string[]): void {
  // Rebuilt only when the list changes: on a one-second refresh, replacing the
  // buttons every pass would take a click out from under the pointer.
  const key = origins.join('\n');
  if (key === pendingShown) return;
  pendingShown = key;

  const row = document.getElementById('approveRow')!;
  const list = document.getElementById('approveList')!;
  list.replaceChildren();
  row.style.display = origins.length > 0 ? '' : 'none';
  for (const origin of origins) {
    const item = document.createElement('div');
    item.className = 'approve-item';
    const name = document.createElement('code');
    name.textContent = origin; // textContent: the origin is page-controlled text
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'open-btn';
    btn.textContent = 'Allow';
    btn.onclick = () => {
      btn.disabled = true;
      send({ type: 'APPROVE_ORIGIN', origin }, () => refresh());
    };
    item.append(name, btn);
    list.append(item);
  }
}

function send(msg: PopupRequest, done: (response: unknown) => void): void {
  chrome.runtime.sendMessage(msg, (response: unknown) => {
    // Read it so Chrome doesn't log "Unchecked runtime.lastError" when the
    // worker had nothing to say (e.g. it was restarting).
    void chrome.runtime.lastError;
    done(response);
  });
}

function refresh(): void {
  send({ type: 'GET_STATE' }, (state) => render(state as PopupStatePayload | undefined));
}

/** Set text only when it differs, so a refresh that changes nothing touches nothing. */
function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

function setClass(el: HTMLElement, className: string): void {
  if (el.className !== className) el.className = className;
}

function setShown(el: HTMLElement, shown: boolean): void {
  const display = shown ? '' : 'none';
  if (el.style.display !== display) el.style.display = display;
}

function render(state: PopupStatePayload | undefined): void {
  const card = document.getElementById('statusCard')!;
  const status = document.getElementById('status')!;
  const statusSub = document.getElementById('statusSub')!;
  const version = document.getElementById('version')!;
  const roomTabs = document.getElementById('roomTabs')!;
  const playerTabs = document.getElementById('playerTabs')!;
  const foot = document.getElementById('foot')!;

  if (!state) {
    setText(status, 'unavailable');
    setText(statusSub, 'The extension is restarting');
    document.body.classList.add('ready');
    return;
  }

  // Three states, not two: with no room open, "waiting for video" sent people
  // looking for a video problem when the missing half was the room.
  const inRoom = state.roomTabs > 0;
  setText(
    status,
    state.status === 'connected' ? 'connected' : inRoom ? 'waiting for video' : 'no room open'
  );
  setClass(card, `status-card anim ${state.status}`);
  const where = state.platform ?? (inRoom ? 'Open your video in a tab' : 'Join a room to start');
  setText(statusSub, state.roomCode ? `Room ${state.roomCode} · ${where}` : where);
  setText(version, state.version);

  // The two halves of the chain, so a machine that "doesn't sync" can be
  // diagnosed here instead of by guesswork: a room tab with no player tab (or
  // vice versa) pinpoints which side never connected.
  setText(
    roomTabs,
    state.sidebarActive ? 'in sidebar' : inRoom ? `${state.roomTabs} connected` : 'none open'
  );
  setClass(roomTabs, `node-value ${inRoom ? 'connected' : 'waiting'}`);
  setText(playerTabs, state.playerTabs > 0 ? `${state.playerTabs} connected` : 'none open');
  setClass(playerTabs, `node-value ${state.playerTabs > 0 ? 'connected' : 'waiting'}`);

  // "Open sidebar" - dock the room into the streaming tab. Only offered when
  // there is both a room to open and a page able to host it; the popup closes
  // itself afterwards, since the thing it just did is the thing to look at.
  const sidebarRow = document.getElementById('sidebarRow')!;
  const sidebarBtn = document.getElementById('openSidebar') as HTMLButtonElement;
  const canDock = state.roomKnown && state.sidebarAvailable && !state.sidebarActive;
  setShown(sidebarRow, canDock);
  if (canDock) {
    sidebarBtn.onclick = () => {
      sidebarBtn.disabled = true;
      send({ type: 'OPEN_SIDEBAR' }, () => window.close());
    };
  }

  renderPending(state.pendingOrigins ?? []);

  // "Open video" - jump this machine to the room host's video. Shown whenever
  // the page has reported one and we're not already watching it.
  const openRow = document.getElementById('openVideoRow')!;
  const openLink = document.getElementById('openVideo') as HTMLAnchorElement;
  const hostVideoUrl = state.hostVideoUrl;
  const alreadyOnIt = hostVideoUrl !== null && state.videoUrl === hostVideoUrl;
  setShown(openRow, Boolean(hostVideoUrl) && !alreadyOnIt);
  if (hostVideoUrl && !alreadyOnIt) {
    openLink.onclick = (e) => {
      e.preventDefault();
      void chrome.tabs.create({ url: hostVideoUrl });
    };
  }

  // Once the panel is docked, the thing worth knowing is how to get it out of
  // the way and back without reaching for the mouse.
  renderFoot(foot, state.sidebarActive || canDock);

  // The entrance waits for this: see .anim in popup.html.
  document.body.classList.add('ready');
}

let footShown = '';
function renderFoot(foot: HTMLElement, hint: boolean): void {
  const key = hint && shortcut ? shortcut : '';
  if (key === footShown) return;
  footShown = key;
  if (!key) {
    foot.textContent = 'Controlled from your SyncFlix room';
    return;
  }
  const kbd = document.createElement('kbd');
  kbd.textContent = key; // textContent: never markup, whatever the binding reads as
  foot.replaceChildren(kbd, document.createTextNode(' shows or hides the sidebar'));
}

// Read from Chrome rather than hardcoded: the binding is the user's to change
// (chrome://extensions/shortcuts), and can be unset if it clashed on install.
try {
  chrome.commands?.getAll((commands) => {
    void chrome.runtime.lastError;
    shortcut = commands?.find((c) => c.name === TOGGLE_COMMAND)?.shortcut ?? '';
    refresh();
  });
} catch {
  // No commands API - the popup just doesn't mention a shortcut.
}

refresh();
// The popup document dies when it closes, so the interval needs no teardown.
window.setInterval(refresh, REFRESH_MS);
