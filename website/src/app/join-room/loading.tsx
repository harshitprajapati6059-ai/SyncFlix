import React from 'react';
import SyncLogo from '@/components/ui/SyncLogo';

/**
 * Shown from the instant the click lands until this route's chunk is evaluated.
 * Without it the App Router holds the previous page on screen for that whole
 * window, and the click looks like it did nothing.
 */
export default function JoinRoomLoading() {
  return (
    <div className="min-h-screen supports-[min-height:100dvh]:min-h-dvh flex flex-col items-center justify-center bg-background px-6">
      <div className="w-full max-w-sm mx-auto flex flex-col items-center">
        <div className="flex items-center gap-3 mb-10">
          <SyncLogo size={40} />
          <span className="text-xl font-semibold tracking-tight text-foreground">Join a room</span>
        </div>

        <div aria-hidden className="w-full animate-pulse">
          <div className="h-3 w-24 rounded bg-muted" />
          <div className="mt-1.5 h-11 w-full rounded-lg bg-muted" />
          <div className="mt-5 h-3 w-20 rounded bg-muted" />
          <div className="mt-1.5 h-11 w-full rounded-lg bg-muted" />
          <div className="mt-5 h-12 w-full rounded-lg bg-muted" />
        </div>
      </div>
    </div>
  );
}
