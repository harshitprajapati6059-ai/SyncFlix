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

type CompanionCommand = 'SIDEBAR_COLLAPSE' | 'SIDEBAR_CLOSE' | 'SIDEBAR_READY';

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

function send(type: CompanionCommand): void {
  if (!isSidebarFrame()) return;
  // Addressed to '*' because the streaming site's origin isn't knowable here -
  // it differs per platform and per country. Nothing sensitive travels: these
  // are two bare commands, and the receiving script acts on them only after
  // checking they came from the frame it created.
  window.parent.postMessage({ source: COMPANION_SOURCE, type }, '*');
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

/** Tear the panel down. The frame goes with it, which leaves the room. */
export function closeSidebar(): void {
  send('SIDEBAR_CLOSE');
}
