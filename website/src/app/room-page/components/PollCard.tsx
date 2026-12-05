'use client';

/**
 * A poll, as it sits in the conversation.
 *
 * Each option is the button that votes for it and the bar that shows how it is
 * doing, in one row: tapping yours again takes the vote back, tapping another
 * moves it. Results are visible from the start - in a room of friends choosing
 * a film, watching the bars move is the fun of it.
 */

import React from 'react';
import { BarChart3, Check, Trophy } from 'lucide-react';
import type { ChatPoll } from '@/types/room';
import { AppleEmojiText } from '@/components/AppleEmoji';

interface Props {
  messageId: string;
  question: string;
  poll: ChatPoll;
  myUserId: string | undefined;
  /** True when we asked it, and so may end it. */
  isSelf: boolean;
  onVote: (messageId: string, option: number | null) => void;
  onClose: (messageId: string) => void;
}

export default function PollCard({
  messageId,
  question,
  poll,
  myUserId,
  isSelf,
  onVote,
  onClose,
}: Props) {
  const counts = poll.options.map(() => 0);
  for (const choice of Object.values(poll.votes)) {
    if (choice >= 0 && choice < counts.length) counts[choice] += 1;
  }
  const total = counts.reduce((sum, n) => sum + n, 0);
  const top = Math.max(...counts);
  const mine = myUserId !== undefined ? poll.votes[myUserId] : undefined;
  const closed = poll.closed === true;

  return (
    <div className="w-full">
      <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-primary">
        <BarChart3 size={11} />
        {closed ? 'Poll ended' : 'Poll'}
      </p>
      <p className="mt-1 text-[13px] font-semibold leading-snug text-foreground [overflow-wrap:anywhere]">
        <AppleEmojiText text={question} size={15} />
      </p>

      <div className="mt-2 space-y-1.5" role="group" aria-label={question}>
        {poll.options.map((option, index) => {
          const count = counts[index];
          const share = total > 0 ? count / total : 0;
          const picked = mine === index;
          const winning = closed && total > 0 && count === top;
          return (
            <button
              key={`opt-${index}`}
              type="button"
              disabled={closed}
              aria-pressed={picked}
              onClick={() => onVote(messageId, picked ? null : index)}
              className={`relative block w-full overflow-hidden rounded-lg border text-left transition-colors duration-150 min-h-[40px] ${
                picked
                  ? 'border-primary bg-primary/10'
                  : 'border-border bg-background/40 enabled:hover:border-muted-foreground'
              } ${closed ? 'cursor-default' : 'active:scale-[0.99]'}`}
            >
              <span
                aria-hidden
                className={`absolute inset-y-0 left-0 transition-[width] duration-300 ease-out ${
                  picked || winning ? 'bg-primary/25' : 'bg-muted-foreground/15'
                }`}
                style={{ width: `${Math.round(share * 100)}%` }}
              />
              <span className="relative flex items-center gap-2 px-2.5 py-2">
                <span
                  className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                    picked
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-muted-foreground/60'
                  }`}
                >
                  {picked && <Check size={10} strokeWidth={3} />}
                </span>
                <span className="min-w-0 flex-1 text-xs font-medium text-foreground [overflow-wrap:anywhere]">
                  <AppleEmojiText text={option} size={14} />
                </span>
                {winning && <Trophy size={11} className="shrink-0 text-[var(--status-host)]" />}
                <span className="shrink-0 text-[10px] font-semibold text-muted-foreground font-mono-data tabular-nums">
                  {total > 0 ? `${Math.round(share * 100)}%` : ''}
                  {count > 0 && <span className="ml-1 opacity-70">({count})</span>}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
        <span>
          {total === 0 ? 'No votes yet' : `${total} ${total === 1 ? 'vote' : 'votes'}`}
          {!closed && mine !== undefined && ' · tap your choice to undo'}
        </span>
        {isSelf && !closed && (
          <button
            type="button"
            onClick={() => onClose(messageId)}
            className="shrink-0 rounded-md px-1.5 py-1 font-semibold text-foreground hover:bg-muted transition-colors"
          >
            End poll
          </button>
        )}
      </div>
    </div>
  );
}
