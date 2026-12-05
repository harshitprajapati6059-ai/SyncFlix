'use client';

/**
 * The card that slides in when a message arrives while you are looking at some
 * other tab of the room.
 *
 * Shaped like the message it is announcing rather than like a system alert: an
 * avatar, who said it, what they said. The whole card is the action, since the
 * only thing anyone wants from it is to go and read the message, and the close
 * button is the one thing inside it that does something else.
 */

import React from 'react';
import { toast } from 'sonner';
import { AtSign, X } from 'lucide-react';
import { AppleEmojiText } from './AppleEmoji';
import { isSidebarFrame } from '@/services/sidebarFrame';

interface ChatToastProps {
  username: string;
  /** Already trimmed to a preview length by the caller. */
  body: string;
  /** True when this message pinged you by name or via @everyone. */
  isMention: boolean;
  /** Other unread messages waiting behind this one. */
  extraCount: number;
  onOpen: () => void;
  onClose: () => void;
}

function ChatToast({ username, body, isMention, extraCount, onOpen, onClose }: ChatToastProps) {
  return (
    // Solid `bg-card`, never a translucent one. An opacity modifier on a var()
    // colour (`bg-[var(--card)]/95`) is something Tailwind cannot compute, so
    // the declaration is dropped outright and the card renders with no
    // background at all - transparent over whatever happens to be behind it.
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
      className={`group relative w-[min(340px,calc(100vw-24px))] flex items-start gap-3 pl-3 pr-2 py-3 rounded-2xl cursor-pointer select-none
        bg-card border shadow-[0_18px_45px_-12px_rgba(0,0,0,0.75)]
        transition-transform duration-150 hover:-translate-y-0.5 active:scale-[0.985]
        ${isMention ? 'border-[var(--status-warning)]' : 'border-border'}`}
    >
      {/* Accent rail. A ping earns a warmer one, so it reads differently at a
          glance without needing to be a different shape. */}
      <span
        aria-hidden
        className={`absolute left-0 top-3 bottom-3 w-[3px] rounded-full ${
          isMention ? 'bg-[var(--status-warning)]' : 'bg-primary'
        }`}
      />

      <div
        className={`shrink-0 w-9 h-9 rounded-full grid place-items-center text-[11px] font-bold uppercase tracking-wide ${
          isMention
            ? 'bg-[var(--status-warning-bg)] text-[var(--status-warning)]'
            : 'bg-secondary text-foreground'
        }`}
      >
        {username.slice(0, 2)}
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="text-[12.5px] font-semibold text-foreground truncate">
            <AppleEmojiText text={username} size={13} />
          </span>
          {isMention && (
            <span className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-[1px] rounded-full bg-[var(--status-warning-bg)] text-[var(--status-warning)] text-[9.5px] font-semibold">
              <AtSign size={9} strokeWidth={2.5} />
              mentioned you
            </span>
          )}
        </div>

        <p className="mt-0.5 text-[12px] leading-snug text-muted-foreground line-clamp-2 break-words">
          <AppleEmojiText text={body} size={13} />
        </p>

        <div className="mt-1.5 flex items-center gap-2">
          <span className="text-[10.5px] font-semibold text-primary">Open chat</span>
          {extraCount > 0 && (
            <span className="text-[10.5px] text-muted-foreground">
              +{extraCount} more {extraCount === 1 ? 'message' : 'messages'}
            </span>
          )}
        </div>
      </div>

      <button
        type="button"
        aria-label="Dismiss"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        className="shrink-0 w-6 h-6 rounded-full grid place-items-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
      >
        <X size={13} />
      </button>
    </div>
  );
}

/** One toast id for all of chat, so a burst replaces itself instead of stacking. */
const CHAT_TOAST_ID = 'syncflix-chat-incoming';

/**
 * The card's own clock.
 *
 * Sonner would time it out for us, but sonner stops the clock for as long as
 * the pointer is over the toast - and decides that from wherever the pointer
 * happens to be resting when the toast slides in. In a panel a few hundred
 * pixels wide the pointer is nearly always resting somewhere the card lands or
 * passes through, so the clock never started and the card stayed until the
 * mouse was next moved away: a message preview parked over the room for
 * minutes. A chat notice is not worth holding the screen for, so it gets a
 * fixed life that nothing extends except another message.
 */
let closeTimer: ReturnType<typeof setTimeout> | null = null;

function clearCloseTimer(): void {
  if (closeTimer === null) return;
  clearTimeout(closeTimer);
  closeTimer = null;
}

/**
 * Sonner paints a container of its own around every toast. This card *is* the
 * container, so that one is stripped back to nothing rather than framing ours
 * in a second border.
 */
const BARE_CONTAINER: React.CSSProperties = {
  background: 'transparent',
  border: 'none',
  boxShadow: 'none',
  padding: 0,
  width: 'auto',
};

export function showChatToast(props: Omit<ChatToastProps, 'onClose'>): void {
  clearCloseTimer();
  toast.custom(
    () => (
      <ChatToast
        {...props}
        // Opening the chat is the end of the card's job, so it goes with the
        // click. Left to its timer it never did: sonner holds a toast for as
        // long as the pointer is over it, the click that opens chat leaves the
        // pointer exactly there, and the card then sat on top of the composer
        // it had just revealed, still offering to "Open chat".
        onOpen={() => {
          dismissChatToast();
          props.onOpen();
        }}
        onClose={dismissChatToast}
      />
    ),
    {
      id: CHAT_TOAST_ID,
      // Timed by closeTimer below, not by sonner - see there.
      duration: Infinity,
      unstyled: true,
      style: BARE_CONTAINER,
      // The docked panel is one narrow column whose bottom edge is the chat
      // composer and the call controls - the two things a card down there
      // would cover. It drops in under the tabs instead (see
      // --toast-offset-top in tailwind.css).
      ...(isSidebarFrame() ? { position: 'top-center' as const } : {}),
    }
  );
  // A ping is worth reading; ordinary chatter is worth noticing.
  closeTimer = setTimeout(dismissChatToast, props.isMention ? 8000 : 4500);
}

/**
 * Take the card down, if it is up. For when the chat it points at has come on
 * screen by some other route - the tab was clicked, the panel was reopened -
 * and there is nothing left for it to announce.
 */
export function dismissChatToast(): void {
  clearCloseTimer();
  toast.dismiss(CHAT_TOAST_ID);
}
