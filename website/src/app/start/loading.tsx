import React from 'react';
import SyncLogo from '@/components/ui/SyncLogo';

/**
 * Without a loading boundary the App Router has nowhere to put a pending
 * navigation, so it keeps the *previous* page on screen - fully rendered and
 * fully interactive-looking - until this route is ready. A click then appears
 * to do nothing at all, which is what reads as lag.
 *
 * This shows the shape of the create/join screen the moment the click lands, so
 * the wait is visible as a page arriving rather than as a frozen one.
 */
export default function StartLoading() {
  return (
    <div className="min-h-screen supports-[min-height:100dvh]:min-h-dvh flex flex-col items-center justify-center bg-background px-6">
      <div className="w-full max-w-sm mx-auto flex flex-col items-center">
        <div className="flex items-center gap-3 mb-6">
          <SyncLogo size={48} />
          <span className="text-2xl font-semibold tracking-tight text-foreground">SyncFlix</span>
        </div>
        <div className="text-center space-y-1 mb-12">
          <p className="text-muted-foreground text-sm font-medium tracking-wide">Minimal UI.</p>
          <p className="text-muted-foreground text-sm font-medium tracking-wide">
            Maximum Synchronization.
          </p>
        </div>

        {/* Same boxes, same heights as the real form, so nothing shifts on swap. */}
        <div aria-hidden className="w-full animate-pulse">
          <div className="h-3 w-20 rounded bg-muted" />
          <div className="mt-1.5 h-11 w-full rounded-lg bg-muted" />
          <div className="mt-3 h-12 w-full rounded-lg bg-muted" />
          <div className="mt-3 h-12 w-full rounded-lg bg-muted" />
        </div>
      </div>
    </div>
  );
}
