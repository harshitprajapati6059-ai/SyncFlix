/**
 * The page side of the docked sidebar.
 *
 * When the room runs as the panel docked into a streaming tab, it is an iframe
 * whose surrounding chrome - the width it occupies, whether it is on screen at
 * all - belongs to the extension's content script, not to React. These are the
 * two things the UI needs to ask that script for.
 *
 * The extension-side listener lives in website/extension/src/sidebar.ts.
 */

const COMPANION_SOURCE = 'syncflix-companion';
/** Tag on what the extension's sidebar host says back to us. */
const SIDEBAR_HOST_SOURCE = 'syncflix-sidebar';

type CompanionCommand = 'SIDEBAR_COLLAPSE' | 'SIDEBAR_CLOSE' | 'SIDEBAR_READY' | 'SIDEBAR_UNREAD';

/**
 * True when this document is the docked panel rather than a room tab.
 *
 * Being framed at all is the test: nothing else embeds the room, and the
 * companion route is only ever reached inside the sidebar.
 */
export function isSidebarFrame(): boolean {
  if (typeof window === 'undefined') return false;
  return window.parent !== window;
}

function send(type: CompanionCommand, extra?: Record<string, number>): void {
  if (!isSidebarFrame()) return;
  // Addressed to '*' because the streaming site's origin isn't knowable here -
  // it differs per platform and per country. Nothing sensitive travels: these
  // are bare commands and a pair of counts, and the receiving script acts on
  // them only after checking they came from the frame it created.
  window.parent.postMessage({ source: COMPANION_SOURCE, type, ...extra }, '*');
}

/**
 * Tell the extension how many chat messages are waiting, so the pill a
 * collapsed panel leaves behind can carry the count. Without it, collapsing
 * the panel to watch full-width meant hearing nothing from the room until you
 * happened to open it again.
 */
export function reportSidebarUnread(count: number, mentions: number): void {
  send('SIDEBAR_UNREAD', { count, mentions });
}

/**
 * Hear whether the panel is on screen or collapsed to its pill.
 *
 * Collapsing only slides the frame out of view - it keeps running, so the call
 * survives - and nothing inside the frame changes when that happens: the
 * document is still visible, the chat tab is still the selected tab. The
 * extension has to say so. Returns an unsubscribe function.
 */
export function onSidebarVisibility(listener: (visible: boolean) => void): () => void {
  if (!isSidebarFrame()) return () => undefined;
  const onMessage = (event: MessageEvent) => {
    // Only the page that frames us speaks for the panel. That page is the
    // streaming site, which is not ours - but all it can say here is whether
    // we are on screen, and the worst a lie does is hold back a toast.
    if (event.source !== window.parent) return;
    const data = event.data as { source?: string; type?: string; visible?: unknown } | null;
    if (data?.source !== SIDEBAR_HOST_SOURCE || data.type !== 'SIDEBAR_VISIBILITY') return;
    listener(data.visible !== false);
  };
  window.addEventListener('message', onMessage);
  // The extension answers every "ready" with where the panel currently is, so
  // saying it again is how a listener that mounted late - after the room
  // connected, possibly after the panel was collapsed - catches up.
  send('SIDEBAR_READY');
  return () => window.removeEventListener('message', onMessage);
}

/**
 * Tell the extension the room is actually running in here.
 *
 * The extension has no other way to know. An iframe's `load` event fires for
 * Chrome's own error page exactly as it does for a room, and a navigation the
 * browser refuses outright - which is what a streaming site framing a room on a
 * local address gets - fires no error event at all. Without this the panel
 * would sit there as a grey box with a broken-page glyph in it, which reads as
 * a broken call rather than a page that was never allowed to load.
 */
export function announceSidebarReady(): void {
  send('SIDEBAR_READY');
}

/** Slide the panel away and give the page its width back, staying in the call. */
export function collapseSidebar(): void {
  send('SIDEBAR_COLLAPSE');
}

/**
 * Tear the panel down. The frame goes with it, which leaves the room.
 *
 * `left` says the user chose to leave, rather than only putting the panel
 * away. The extension passes that on itself: this frame is destroyed by the
 * very message that carries it, so anything it says through its own bridge on
 * the way out may never be delivered.
 */
export function closeSidebar(left = false): void {
  send('SIDEBAR_CLOSE', left ? { left: 1 } : undefined);
}
