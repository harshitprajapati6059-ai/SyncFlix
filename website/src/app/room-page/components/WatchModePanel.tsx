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

import React from 'react';
import { PanelRight, ExternalLink } from 'lucide-react';
import { useRoom } from '@/context/RoomContext';
import { openExtensionSidebar } from '@/services/extensionBridge';
import { useIsTouchDevice } from '@/hooks/useMediaQuery';

export default function WatchModePanel() {
  const { extensionState, hostVideo } = useRoom();
  const isTouchDevice = useIsTouchDevice();

  // Mobile browsers run no extensions at all, so there is no sidebar to dock
  // and no honest way to phrase this. ExtensionPanel already says as much.
  if (isTouchDevice || extensionState.status === 'disconnected') return null;

  const canDock = extensionState.sidebarAvailable;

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
              onClick={openExtensionSidebar}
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
              This tab steps out so you don’t join twice.
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
