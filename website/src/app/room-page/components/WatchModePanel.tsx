'use client';

/**
 * The entry point for watch mode: move this room into a panel docked beside the
 * video, so the call, chat and reactions sit next to what everyone is watching
 * instead of in a tab nobody is looking at.
 *
 * Only offered where it can actually work. The extension does the docking, so
 * without it there is nothing to offer; and it needs a streaming tab to dock
 * into, so before one is open the card explains what's missing rather than
 * presenting a button that would quietly do nothing.
 */

import React, { useCallback } from 'react';
import { PanelRight, ExternalLink } from 'lucide-react';
import { useRoom } from '@/context/RoomContext';
import { openExtensionSidebar } from '@/services/extensionBridge';
import { useIsTouchDevice } from '@/hooks/useMediaQuery';

/**
 * True when this room is served from an address the browser calls local.
 *
 * Watch mode cannot work from one, and the reason is nothing to do with this
 * app: Chrome refuses any request from a public page to a local address, and
 * the docked panel is a frame on the streaming site making exactly that
 * request. The panel that never appears looks like a broken call, so this is
 * said up front rather than discovered from an error card inside a page that
 * failed to load. Serving dev through a tunnel is what the extension's
 * manifest and next.config already expect - see the README.
 */
function roomIsOnLocalAddress(): boolean {
  if (typeof window === 'undefined') return false;
  const { hostname } = window.location;
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true;
  if (hostname === '::1' || hostname === '[::1]' || hostname.endsWith('.local')) return true;
  const v4 = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!v4) return false;
  const [a, b] = [Number(v4[1]), Number(v4[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

export default function WatchModePanel() {
  const { extensionState, hostVideo, videoCallState, leaveCall } = useRoom();
  const isTouchDevice = useIsTouchDevice();

  /**
   * Hand the room over, call included.
   *
   * The order is the whole of it. A call cannot be in two places at once - the
   * panel joins under this same identity, so the room tab has to be off the
   * call before the panel is on it - and *this* is the moment to do it, while
   * this tab is still unambiguously the one in the call. Left to the unmount
   * that follows the panel announcing itself, the hang-up races the panel's
   * arrival: everyone else has one connection per person, keyed by who you are,
   * so a goodbye landing after the panel's hello tears down the connection it
   * just made and leaves the new tiles stuck on "Connecting…" until a watchdog
   * gets round to rebuilding them. Which of the two won varied by how fast the
   * panel loaded, which is why the handover worked some of the time.
   *
   * Leaving first costs a visible blink - a second or so where the room sees
   * you drop and come back - and that is honest: the camera really is being
   * closed here and opened again in the frame.
   */
  const handOver = useCallback(() => {
    if (videoCallState.inCall) {
      leaveCall();
      openExtensionSidebar({
        camera: videoCallState.cameraOn,
        // Screen sharing doesn't survive the move: the capture belongs to this
        // document, and the picker can't be reopened on the user's behalf. The
        // mic it was sharing with is what carries over.
        mic: videoCallState.micOn,
      });
      return;
    }
    openExtensionSidebar();
  }, [videoCallState.inCall, videoCallState.cameraOn, videoCallState.micOn, leaveCall]);

  // Mobile browsers run no extensions at all, so there is no sidebar to dock
  // and no honest way to phrase this. ExtensionPanel already says as much.
  if (isTouchDevice || extensionState.status === 'disconnected') return null;

  const canDock = extensionState.sidebarAvailable;
  // Checked at render rather than once at module load so it follows the tab it
  // is actually running in.
  const localRoom = roomIsOnLocalAddress();

  return (
    <div className="px-4 sm:px-5 pt-4">
      <div className="rounded-xl border border-border bg-card overflow-hidden">
        <div className="flex items-start gap-3 px-4 py-3">
          <PanelRight size={16} className="text-primary shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-foreground">Watch mode</p>
            <p className="text-[11px] leading-snug text-muted-foreground">
              {canDock
                ? 'Shrink the video page and dock this room beside it - call, chat and reactions, all in one tab.'
                : 'Open your video in another tab, then come back to dock this room beside it.'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 px-4 pb-3">
          {canDock ? (
            <button
              onClick={handOver}
              className="btn-primary inline-flex items-center gap-2 !px-3.5 !py-2 text-xs"
            >
              <PanelRight size={13} />
              Move to sidebar
            </button>
          ) : (
            hostVideo.videoUrl && (
              <a
                href={hostVideo.videoUrl}
                target="_blank"
                rel="noreferrer"
                className="btn-primary inline-flex items-center gap-2 !px-3.5 !py-2 text-xs"
              >
                <ExternalLink size={13} />
                Open the room’s video
              </a>
            )
          )}
          {canDock && (
            <span className="text-[10px] text-muted-foreground">
              {videoCallState.inCall
                ? 'Your call moves with it - this tab steps out so you don’t join twice.'
                : 'This tab steps out so you don’t join twice.'}
            </span>
          )}
        </div>

        {canDock && localRoom && (
          <div className="mx-4 mb-3 px-3 py-2 rounded-lg border border-[var(--status-warning)]/40 bg-[var(--status-warning)]/5">
            <p className="text-[11px] leading-snug text-muted-foreground">
              <span className="font-semibold text-foreground">
                Watch mode won’t open from{' '}
                {typeof window !== 'undefined' ? window.location.host : ''}.
              </span>{' '}
              A streaming site isn’t allowed to load a panel from a local address, so the panel
              comes up empty. Serve this room from a public https address - a dev tunnel is enough -
              and dock it from there.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
