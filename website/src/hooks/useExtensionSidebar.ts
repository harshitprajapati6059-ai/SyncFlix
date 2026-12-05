'use client';

/**
 * Watches the extension for whether the room has been docked into a streaming
 * tab - deliberately from *outside* RoomProvider.
 *
 * The handover has to unmount the provider, not merely hide it. The sidebar
 * joins the room as a full participant, so a room tab that stayed subscribed
 * would put one person in the roster and the call twice: two tiles, two
 * presence entries, and two peer connections for everyone else to negotiate.
 * A flag read from inside the provider could never switch the provider off, so
 * this reads the bridge on its own.
 */

import { useEffect, useState } from 'react';
import { connectExtensionBridge } from '@/services/extensionBridge';

export interface ExtensionSidebarState {
  /** True once the extension has answered at all. */
  extensionPresent: boolean;
  /** True when a streaming tab is open and able to host the sidebar. */
  sidebarAvailable: boolean;
  /** True while the sidebar is holding the room. */
  sidebarActive: boolean;
  /**
   * True once the user has left the room from the sidebar this tab handed it
   * to. The tab must not take the room back - that would undo the leave.
   */
  leftViaSidebar: boolean;
}

const INITIAL: ExtensionSidebarState = {
  extensionPresent: false,
  sidebarAvailable: false,
  sidebarActive: false,
  leftViaSidebar: false,
};

/**
 * How long the sidebar has to stay gone before this tab believes it.
 *
 * Chrome recycles an idle MV3 service worker every few minutes. Every port goes
 * with it, the sidebar's included, and the worker's registry comes back empty
 * until each content script reconnects a second later. Whichever of them wins
 * that race decides what this tab is told - so a room that had been handed over
 * would be handed *back* for a moment, on nothing but a worker restart.
 *
 * Coming back means remounting the provider: rejoining the room, dropping the
 * call this tab thought it had left, and closing the picture-in-picture window
 * with it - and then losing all of it again a second later when the sidebar
 * reconnects. Riding out the gap costs a beat when the panel is genuinely
 * closed, and nothing at all otherwise.
 */
const SIDEBAR_GONE_GRACE_MS = 4000;

export function useExtensionSidebar(): ExtensionSidebarState {
  const [state, setState] = useState<ExtensionSidebarState>(INITIAL);

  useEffect(() => {
    // Only the disappearance is delayed. The sidebar announcing itself is acted
    // on at once: until this tab stands down, the same person is in the room
    // twice.
    let goneTimer: number | null = null;
    let handedOver = false;
    const clearGoneTimer = () => {
      if (goneTimer === null) return;
      window.clearTimeout(goneTimer);
      goneTimer = null;
    };

    const disconnect = connectExtensionBridge({
      onStateChange: (extension) => {
        setState((prev) =>
          prev.extensionPresent && prev.sidebarAvailable === extension.sidebarAvailable
            ? prev
            : { ...prev, extensionPresent: true, sidebarAvailable: extension.sidebarAvailable }
        );

        if (extension.sidebarActive) {
          clearGoneTimer();
          if (!handedOver) {
            handedOver = true;
            setState((prev) => ({ ...prev, sidebarActive: true }));
          }
        } else if (handedOver && goneTimer === null) {
          goneTimer = window.setTimeout(() => {
            goneTimer = null;
            handedOver = false;
            setState((prev) => ({ ...prev, sidebarActive: false }));
          }, SIDEBAR_GONE_GRACE_MS);
        }
      },
      // Playback events are the provider's business; this listener only exists
      // for the one flag above.
      onPlayerEvent: () => undefined,
      // Only meaningful to a tab whose room is in the sidebar: any other tab is
      // in a room of its own, which nobody just left.
      onRoomLeft: () => {
        if (!handedOver) return;
        clearGoneTimer();
        setState((prev) => ({ ...prev, leftViaSidebar: true }));
      },
    });

    return () => {
      clearGoneTimer();
      disconnect();
    };
  }, []);

  return state;
}
