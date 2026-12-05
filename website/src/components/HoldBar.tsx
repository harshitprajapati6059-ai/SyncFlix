'use client';

import React, { useEffect, useState } from 'react';
import { Coffee, Play } from 'lucide-react';
import { useRoom } from '@/context/RoomContext';
import { AppleEmojiText } from './AppleEmoji';

/**
 * The room-wide "waiting for…" banner for BRB holds (see context/roomFeatures).
 *
 * Floats at the top of whatever surface the room is in - the room page or the
 * docked sidebar - so it is seen from any tab, and stays out of the layout so
 * nothing jumps when it comes and goes.
 */
export function HoldBar({
  topClassName = 'top-2',
  inline = false,
}: {
  /** Clears whatever header the surface has, so the room code stays visible. */
  topClassName?: string;
  /**
   * Take a row of the layout instead of floating over it.
   *
   * Floating is right on the room page, which has width to spare around the
   * pill. The docked panel has none: the pill is as wide as the column, so
   * wherever it floats it covers something for the whole length of the hold -
   * it used to sit on the Call / Chat / People tabs, which could not be
   * clicked until whoever was away came back.
   */
  inline?: boolean;
}) {
  const { features, currentUser, amHost } = useRoom();
  const { holds, resumeAt, holdingSelf, releaseHold, resumeAnyway } = features;
  const now = useTicker(holds.length > 0 || resumeAt !== null);

  if (holds.length === 0 && resumeAt === null) return null;

  const counting = holds.length === 0 && resumeAt !== null;
  const left = counting ? Math.max(1, Math.ceil((resumeAt! - now) / 1000)) : 0;
  const others = holds.filter((h) => h.userId !== currentUser?.userId);
  const oldest = holds.reduce((m, h) => Math.min(m, h.since), Infinity);
  const away = Number.isFinite(oldest) ? formatAway(now - oldest) : '';

  return (
    <div
      role="status"
      aria-live="polite"
      data-hold-bar
      className={
        inline
          ? 'flex shrink-0 justify-center border-b border-border bg-card px-3 py-2'
          : `pointer-events-none fixed inset-x-0 ${topClassName} z-[60] flex justify-center px-3`
      }
    >
      <div
        className={`pointer-events-auto flex max-w-[min(32rem,100%)] items-center gap-2.5 rounded-full border border-border py-1.5 pl-3 pr-1.5 fade-in-up ${
          inline ? 'bg-muted/60' : 'bg-card/95 shadow-2xl backdrop-blur'
        }`}
      >
        {counting ? (
          <>
            <span
              key={left}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold text-primary-foreground hold-pop"
            >
              {left}
            </span>
            <span className="pr-3 text-xs font-semibold text-foreground">
              Everyone&apos;s back - resuming
            </span>
          </>
        ) : (
          <>
            <Coffee size={15} className="shrink-0 text-[var(--status-warning)]" />
            <span className="min-w-0 truncate text-xs text-foreground">
              {holdingSelf && others.length === 0 ? (
                <>
                  <span className="font-semibold">Paused for you</span>
                  <span className="text-muted-foreground"> · the room is waiting</span>
                </>
              ) : (
                <>
                  <span className="text-muted-foreground">Waiting for </span>
                  <span className="font-semibold">
                    <Names
                      names={holds.map((h) =>
                        h.userId === currentUser?.userId ? 'you' : h.username
                      )}
                    />
                  </span>
                </>
              )}
              {away && <span className="font-mono text-muted-foreground"> · {away}</span>}
            </span>
            {holdingSelf ? (
              <button
                type="button"
                onClick={releaseHold}
                className="shrink-0 inline-flex items-center gap-1 rounded-full bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition-transform active:scale-95"
              >
                <Play size={12} /> I&apos;m back
              </button>
            ) : amHost ? (
              <button
                type="button"
                onClick={resumeAnyway}
                className="shrink-0 rounded-full border border-border px-3 py-1.5 text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground"
              >
                Resume anyway
              </button>
            ) : (
              <span className="w-2" />
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** "BRB" - hold the video for yourself. */
export function HoldButton({ className }: { className?: string }) {
  const { features } = useRoom();
  const { holdingSelf, requestHold, releaseHold } = features;
  return (
    <button
      type="button"
      onClick={holdingSelf ? releaseHold : requestHold}
      aria-pressed={holdingSelf}
      title={
        holdingSelf
          ? "You're back - let the room resume"
          : 'BRB - pause for everyone until you come back'
      }
      className={
        className ??
        `shrink-0 inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider transition-colors ${
          holdingSelf
            ? 'bg-primary text-primary-foreground'
            : 'bg-muted text-muted-foreground hover:text-foreground'
        }`
      }
    >
      <Coffee size={11} />
      {holdingSelf ? "I'm back" : 'BRB'}
    </button>
  );
}

function Names({ names }: { names: string[] }) {
  const shown = names.slice(0, 2);
  const rest = names.length - shown.length;
  return (
    <>
      {shown.map((n, i) => (
        <React.Fragment key={i}>
          {i > 0 && (i === shown.length - 1 && rest === 0 ? ' and ' : ', ')}
          <AppleEmojiText text={n} size={12} />
        </React.Fragment>
      ))}
      {rest > 0 && ` and ${rest} more`}
    </>
  );
}

function formatAway(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function useTicker(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(t);
  }, [on]);
  return now;
}
