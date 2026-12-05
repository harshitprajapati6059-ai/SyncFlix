'use client';

/**
 * The frame both in-page players share: a header naming what is playing, and
 * the strip of room actions under it.
 *
 * The header is where "what is this, how long is it, make it go away" lives,
 * so that removing a video is one obvious click on the video itself rather
 * than a text link somewhere below it - and so a YouTube link and a file from
 * this device look like two sources of the same player, not two features.
 */

import React from 'react';
import { X } from 'lucide-react';

/** "47 sec", "12 min", "1 h 42 min". Empty while unknown. */
export function formatLength(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return `${Math.round(seconds)} sec`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

export interface HeaderChoice {
  id: string;
  label: string;
}

interface PlayerHeaderProps {
  icon: React.ReactNode;
  title: React.ReactNode;
  /** Plain-text title, for the tooltip when the visible one is cut short. */
  titleText?: string;
  /** Seconds. Hidden while unknown. */
  duration?: number;
  /** A short segmented choice on the right - audio languages, for instance. */
  choices?: HeaderChoice[];
  activeChoice?: string | null;
  onChoice?: (id: string) => void;
  choicesLabel?: string;
  /** Anything else for the right-hand side, before the close button. */
  extra?: React.ReactNode;
  /** Shown as the X. Omitted when there is nothing this person may close. */
  onClose?: () => void;
  closeLabel?: string;
}

export function PlayerHeader({
  icon,
  title,
  titleText,
  duration,
  choices,
  activeChoice,
  onChoice,
  choicesLabel = 'Choose',
  extra,
  onClose,
  closeLabel = 'Remove video',
}: PlayerHeaderProps) {
  const length = formatLength(duration ?? 0);
  return (
    <div className="player-head flex items-center gap-2.5 px-3 sm:px-4 py-2.5 min-w-0">
      <span className="shrink-0 text-primary" aria-hidden>
        {icon}
      </span>
      <p className="min-w-0 flex items-baseline gap-1.5 text-sm" title={titleText}>
        <span className="truncate font-semibold text-foreground">{title}</span>
        {length && (
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">· {length}</span>
        )}
      </p>
      <span className="flex-1" />
      {extra}
      {choices && choices.length > 1 && onChoice && (
        <div
          role="group"
          aria-label={choicesLabel}
          className="hidden sm:flex shrink-0 items-center gap-0.5 rounded-lg bg-muted/60 p-0.5"
        >
          {choices.map((choice) => (
            <button
              key={choice.id}
              type="button"
              aria-pressed={choice.id === activeChoice}
              onClick={() => onChoice(choice.id)}
              className={`max-w-[8rem] truncate rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                choice.id === activeChoice
                  ? 'bg-background text-foreground shadow-[0_0_0_1px_var(--border)]'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {choice.label}
            </button>
          ))}
        </div>
      )}
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label={closeLabel}
          title={closeLabel}
          className="tap-44 shrink-0 -mr-1 inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <X size={16} />
        </button>
      )}
    </div>
  );
}

interface SourceActionsProps {
  /** The other source, as a verb: "Play a file instead". */
  switchLabel: string;
  onSwitch: () => void;
  /** Take the room off its video entirely. Host only. */
  onRemove?: () => void;
  /** Shown on the left, e.g. "Press play to start it for everyone". */
  hint?: React.ReactNode;
}

/** The row under a player: switch source, remove the video. */
export function SourceActions({ switchLabel, onSwitch, onRemove, hint }: SourceActionsProps) {
  return (
    <div className="flex items-center justify-between flex-wrap gap-x-3 gap-y-1 mt-2">
      <div className="min-w-0 text-xs">{hint}</div>
      <div className="flex items-center gap-3 shrink-0">
        <button
          type="button"
          onClick={onSwitch}
          className="text-xs font-semibold text-primary hover:underline underline-offset-2"
        >
          {switchLabel}
        </button>
        {onRemove && (
          <button
            type="button"
            onClick={onRemove}
            className="text-xs text-muted-foreground hover:text-foreground transition-colors"
          >
            Remove video
          </button>
        )}
      </div>
    </div>
  );
}
