'use client';

/**
 * What this tab becomes once the room has moved into the sidebar docked beside
 * the video.
 *
 * This is not a cosmetic "the room is elsewhere" notice: RoomPageContent has
 * unmounted the provider behind it, so this tab really has left the roster and
 * the call. That is the point - the sidebar is a full participant, and two live
 * surfaces would seat the same person twice.
 */

import React from 'react';
import { useRouter } from 'next/navigation';
import { PanelRight, ArrowLeft, LogOut } from 'lucide-react';
import SyncLogo from '@/components/ui/SyncLogo';
import { closeExtensionSidebar } from '@/services/extensionBridge';

export default function RoomHandedOff({ code }: { code: string }) {
  const router = useRouter();

  return (
    <div className="flex flex-col items-center justify-center h-screen supports-[height:100dvh]:h-dvh gap-5 px-6 text-center bg-background">
      <div className="flex items-center gap-2.5">
        <SyncLogo size={26} />
        <span className="text-base font-semibold text-foreground">SyncFlix</span>
      </div>

      <div className="flex items-center gap-2.5 px-4 py-3 rounded-xl border border-primary/40 bg-primary/5">
        <PanelRight size={16} className="text-primary shrink-0" />
        <span className="text-sm font-semibold text-foreground">
          Room <code className="font-mono tracking-widest">{code}</code> is in your video tab
        </span>
      </div>

      <p className="max-w-[380px] text-xs leading-relaxed text-muted-foreground">
        Your call, chat and reactions are in the sidebar next to what you’re watching. This tab has
        stepped out of the room so you don’t show up twice - you can leave it open or close it.
      </p>

      <div className="flex items-center gap-2">
        <button
          onClick={closeExtensionSidebar}
          className="btn-primary inline-flex items-center gap-2 !px-4 !py-2 text-xs"
        >
          <ArrowLeft size={13} />
          Bring the room back here
        </button>
        <button
          onClick={() => router?.push('/')}
          className="btn-ghost inline-flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground hover:text-foreground"
        >
          <LogOut size={13} />
          Home
        </button>
      </div>
    </div>
  );
}
