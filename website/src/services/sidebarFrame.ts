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

type CompanionCommand = 'SIDEBAR_COLLAPSE' | 'SIDEBAR_CLOSE';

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

/** Slide the panel away and give the page its width back, staying in the call. */
export function collapseSidebar(): void {
  send('SIDEBAR_COLLAPSE');
}

/** Tear the panel down. The frame goes with it, which leaves the room. */
export function closeSidebar(): void {
  send('SIDEBAR_CLOSE');
}
