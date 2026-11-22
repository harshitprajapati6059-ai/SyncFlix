'use client';

import React, { useEffect, useState } from 'react';
import { AlertCircle, RefreshCw, Home } from 'lucide-react';
import SyncLogo from '@/components/ui/SyncLogo';
import { diagnoseConnection, type ConnectionProblem } from '@/services/roomService';

export default function RoomConnecting() {
  return (
    <div
      suppressHydrationWarning
      className="min-h-screen flex flex-col items-center justify-center bg-background gap-4"
    >
      <div className="heartbeat">
        <SyncLogo size={48} />
      </div>
      <div className="text-center space-y-1">
        <p className="text-sm font-medium text-foreground">Connecting to room</p>
        <p className="text-xs text-muted-foreground">Establishing realtime connection...</p>
      </div>
      <div className="flex gap-1 mt-2">
        {Array.from({ length: 3 })?.map((_, i) => (
          <span
            key={`loading-dot-${i}`}
            suppressHydrationWarning
            className="w-1.5 h-1.5 rounded-full bg-primary pulse-dot"
            style={{ animationDelay: `${i * 0.2}s` }}
          />
        ))}
      </div>
    </div>
  );
}

const PROBLEM_TEXT: Record<ConnectionProblem, { title: string; detail: string }> = {
  offline: {
    title: "You're offline",
    detail: 'The room will open by itself as soon as this device is back on the internet.',
  },
  unreachable: {
    title: "Can't reach the SyncFlix server",
    detail:
      'The service may be down for the moment. This page keeps trying, and opens the room as soon as it gets through.',
  },
  rejected: {
    title: 'The SyncFlix server refused the connection',
    detail: "This is a problem on our side, not yours - retrying won't fix it until it is sorted.",
  },
  misconfigured: {
    title: "SyncFlix isn't set up to connect",
    detail: "This build has no server credentials. It's a problem on our side, not yours.",
  },
};

/**
 * Shown in place of the connecting spinner once the room has failed to connect
 * for long enough to say so (see realtimeService's INITIAL_CONNECT_DEADLINE_MS).
 *
 * The connection keeps retrying underneath, so this is not a dead end: the
 * room replaces it by itself the moment an attempt lands. It exists because a
 * spinner that never resolves - which is what a paused or deleted Supabase
 * project used to produce - tells the person nothing at all.
 */
export function RoomUnreachable({ code }: { code: string }) {
  const [problem, setProblem] = useState<ConnectionProblem>('unreachable');

  useEffect(() => {
    let cancelled = false;
    const diagnose = () => {
      void diagnoseConnection().then((found) => {
        if (!cancelled) setProblem(found);
      });
    };
    diagnose();
    // Going on or offline changes the advice.
    window.addEventListener('online', diagnose);
    window.addEventListener('offline', diagnose);
    return () => {
      cancelled = true;
      window.removeEventListener('online', diagnose);
      window.removeEventListener('offline', diagnose);
    };
  }, []);

  const text = PROBLEM_TEXT[problem];

  return (
    <div className="min-h-screen supports-[min-height:100dvh]:min-h-dvh flex flex-col items-center justify-center bg-background gap-5 px-6 text-center">
      <SyncLogo size={40} />
      <div className="flex items-start gap-2.5 max-w-[400px] p-4 rounded-xl text-left bg-[var(--status-error-bg)] border border-[var(--status-error)]/20">
        <AlertCircle size={16} className="text-[var(--status-error)] mt-0.5 shrink-0" />
        <div className="space-y-1">
          <p className="text-sm font-semibold text-foreground">{text.title}</p>
          <p className="text-xs leading-relaxed text-muted-foreground">{text.detail}</p>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        Room <code className="font-mono tracking-widest text-foreground">{code}</code>
      </p>
      <div className="flex items-center gap-2">
        <button
          onClick={() => window.location.reload()}
          className="btn-primary inline-flex items-center gap-2 !px-4 !py-2 text-xs"
        >
          <RefreshCw size={13} />
          Try again
        </button>
        <button
          onClick={() => {
            window.location.href = '/';
          }}
          className="btn-ghost inline-flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground hover:text-foreground"
        >
          <Home size={13} />
          Home
        </button>
      </div>
    </div>
  );
}
