'use client';

/**
 * Room chat.
 *
 * The panel owns everything about composing and reading; each message's own
 * gestures live in ChatMessageRow. Three things are worth knowing here:
 *
 *   - Replies quote a snapshot of the original rather than a pointer to it.
 *     There is no history server, so a pointer would resolve to nothing for
 *     anyone who joined after the original was sent.
 *   - The mention popup matches against the live presence roster, which is the
 *     only source of names in a room with no accounts.
 *   - Auto-scroll only follows the conversation when you were already at the
 *     bottom. Scrolling up to re-read something and being yanked back down by
 *     someone else's message is the worst thing a chat panel can do.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState, KeyboardEvent } from 'react';
import {
  ArrowDown,
  AtSign,
  Bell,
  BellOff,
  Loader2,
  MessageSquare,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { useRoom } from '@/context/RoomContext';
import type { ChatMessage, ChatReplyRef } from '@/types/room';
import { AppleEmojiText } from '@/components/AppleEmoji';
import EmojiPickerButton from '@/components/EmojiPickerButton';
import AppleEmojiInput from '@/components/AppleEmojiInput';
import { HoldButton } from '@/components/HoldBar';
import { AI_USER_ID } from '@/context/roomFeatures';
import ChatMessageRow from './ChatMessageRow';
import {
  activeMentionQuery,
  applyMention,
  matchMentionTargets,
  mentionsUser,
  MENTION_EVERYONE,
  type MentionQuery,
  type MentionTarget,
} from '@/utils/mentions';
import {
  desktopNotificationsEnabled,
  notificationPermission,
  requestNotificationPermission,
  setDesktopNotificationsEnabled,
  type NotificationPermissionState,
} from '@/services/notifications';

const AI_MENTION_TARGET: MentionTarget = { userId: AI_USER_ID, username: 'ai' };

/** Mentions cost characters, so there is a little more room than a bare line. */
const MAX_MESSAGE_LENGTH = 300;
/** Within this far of the bottom counts as "following the conversation". */
const AT_BOTTOM_SLACK_PX = 64;
/** How long a jumped-to message keeps its ring. */
const HIGHLIGHT_MS = 1600;
/** Fewer missed messages than this is quicker to just read. */
const CATCH_UP_MIN = 4;

export default function ChatPanel() {
  const {
    chatMessages,
    sendChatMessage,
    toggleReaction,
    deleteMessageForMe,
    deleteMessageForEveryone,
    currentUser,
    users,
    connectionStatus,
    features,
  } = useRoom();
  const [input, setInput] = useState('');
  const myIdForCatchUp = currentUser?.userId;

  // ─── "Catch me up" ─────────────────────────────────────────────────────────
  // When you come back - to the tab, or from a BRB hold - to a pile of messages
  // you weren't there for, SyncFlix AI can give you the gist in a few lines.
  // Marked by position in the list: everything after the mark arrived while you
  // were away.
  const awayMark = useRef<number | null>(null);
  const messagesRef = useRef(chatMessages);
  messagesRef.current = chatMessages;
  const [missed, setMissed] = useState<ChatMessage[] | null>(null);
  const [catchUpText, setCatchUpText] = useState<string | null>(null);
  const [catchingUp, setCatchingUp] = useState(false);
  const holdingSelf = features.holdingSelf;

  const markAway = useCallback(() => {
    if (awayMark.current === null) awayMark.current = messagesRef.current.length;
  }, []);
  const markBack = useCallback(() => {
    const from = awayMark.current;
    awayMark.current = null;
    if (from === null) return;
    const fromOthers = messagesRef.current
      .slice(from)
      .filter((m) => m.userId !== myIdForCatchUp && !m.localOnly && !m.deleted);
    if (fromOthers.length >= CATCH_UP_MIN) {
      setMissed(fromOthers);
      setCatchUpText(null);
    }
  }, [myIdForCatchUp]);

  useEffect(() => {
    const onVis = () => (document.hidden ? markAway() : markBack());
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [markAway, markBack]);
  useEffect(() => {
    if (holdingSelf) markAway();
    else markBack();
  }, [holdingSelf, markAway, markBack]);

  const runCatchUp = useCallback(async () => {
    if (!missed || catchingUp) return;
    setCatchingUp(true);
    const text = await features.catchUp(missed);
    setCatchingUp(false);
    setCatchUpText(
      text ??
        (features.aiStatus === 'unavailable'
          ? "SyncFlix AI isn't switched on yet - it needs a free Gemini API key."
          : "Couldn't summarise that just now. Try again in a moment.")
    );
  }, [missed, catchingUp, features]);
  const [replyTo, setReplyTo] = useState<ChatReplyRef | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const messageEls = useRef(new Map<string, HTMLDivElement>());

  const myId = currentUser?.userId;

  // ─── Mention targets ───────────────────────────────────────────────────────
  // Everyone in the room resolves for *rendering* (including us, since being
  // pinged is the point), but the picker leaves us out; nobody pings themselves.
  // SyncFlix AI rides along as "@ai", so it is offered in the picker next to
  // @everyone and highlighted in messages like any other mention.
  const mentionTargets = useMemo<MentionTarget[]>(
    () => [
      AI_MENTION_TARGET,
      ...users.map((user) => ({ userId: user.userId, username: user.username })),
    ],
    [users]
  );
  const pickerTargets = useMemo(
    () => mentionTargets.filter((target) => target.userId !== myId),
    [mentionTargets, myId]
  );

  const [mention, setMention] = useState<MentionQuery | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const mentionMatches = useMemo(
    () => (mention ? matchMentionTargets(mention.query, pickerTargets) : []),
    [mention, pickerTargets]
  );
  const mentionOpen = mention !== null && mentionMatches.length > 0;
  // Clamp rather than reset, so the list re-filtering under the cursor as you
  // type never leaves the selection pointing past the end.
  const activeIndex = Math.min(mentionIndex, Math.max(0, mentionMatches.length - 1));

  const refreshMention = useCallback((value: string, caret: number | null) => {
    setMention(caret === null ? null : activeMentionQuery(value, caret));
  }, []);

  // ─── Scroll position ───────────────────────────────────────────────────────
  const atBottomRef = useRef(true);
  const [missedBelow, setMissedBelow] = useState(0);

  // Scrolls the list itself, never scrollIntoView. That walks up and scrolls
  // every ancestor too - including the overflow-hidden pane tracks the room's
  // tabs slide in, which shoved the whole layout sideways whenever a message
  // arrived while chat was mounted but off screen.
  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const list = listRef.current;
    list?.scrollTo({ top: list.scrollHeight, behavior });
    atBottomRef.current = true;
    setMissedBelow(0);
  }, []);

  // Only scrolling *up* lets go of the bottom. Judging by distance alone broke
  // during a burst: each arrival starts a smooth scroll, the next message lands
  // mid-animation, and the scroll events in between measured the list as far
  // from the bottom it was still travelling towards - so the panel decided you
  // had scrolled away and stopped following after a handful of messages.
  const lastScrollTopRef = useRef(0);
  const handleScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const movedUp = el.scrollTop < lastScrollTopRef.current - 1;
    lastScrollTopRef.current = el.scrollTop;
    if (distance <= AT_BOTTOM_SLACK_PX) {
      atBottomRef.current = true;
      setMissedBelow(0);
    } else if (movedUp) {
      atBottomRef.current = false;
    }
  }, []);

  // Only a *growing* list is new conversation. Deleting for yourself shortens
  // it, and that must not read as an arrival to scroll to or count as missed.
  const seenLengthRef = useRef(0);
  useEffect(() => {
    const grew = chatMessages.length > seenLengthRef.current;
    const firstBatch = seenLengthRef.current === 0;
    seenLengthRef.current = chatMessages.length;
    if (!grew || chatMessages.length === 0) return;

    const last = chatMessages[chatMessages.length - 1];
    // Our own message always pulls the view down, since we just pressed send.
    if (atBottomRef.current || last.userId === myId) {
      scrollToBottom(firstBatch ? 'auto' : 'smooth');
    } else {
      setMissedBelow((count) => count + 1);
    }
    // Length alone: reactions and deletions mutate the array in place, and
    // neither should move anyone's scroll position.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatMessages.length, myId, scrollToBottom]);

  // ─── Reply quotes ──────────────────────────────────────────────────────────
  const registerEl = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) messageEls.current.set(id, el);
    else messageEls.current.delete(id);
  }, []);

  const startReply = useCallback((message: ChatMessage) => {
    setReplyTo({
      id: message.id,
      userId: message.userId,
      username: message.username,
      message: message.message,
    });
    inputRef.current?.focus();
  }, []);

  const handleDeleteForMe = useCallback(
    (messageId: string) => {
      deleteMessageForMe(messageId);
      // Don't leave the composer quoting something this client no longer has.
      setReplyTo((current) => (current?.id === messageId ? null : current));
    },
    [deleteMessageForMe]
  );

  const jumpToQuoted = useCallback((messageId: string) => {
    const el = messageEls.current.get(messageId);
    const list = listRef.current;
    // Not in our list: sent before we joined, since there is no chat history.
    if (!el || !list) return;
    // Centred by hand for the same reason scrollToBottom avoids scrollIntoView.
    const elRect = el.getBoundingClientRect();
    const listRect = list.getBoundingClientRect();
    const top =
      list.scrollTop + (elRect.top - listRect.top) - (list.clientHeight - elRect.height) / 2;
    list.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    setHighlightId(messageId);
  }, []);

  useEffect(() => {
    if (!highlightId) return;
    const timer = setTimeout(() => setHighlightId(null), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlightId]);

  // ─── Composing ─────────────────────────────────────────────────────────────
  const insertAtCaret = useCallback(
    (text: string) => {
      const el = inputRef.current;
      // Read the value off the element, not out of `input`. The emoji panel now
      // stays open across picks, and the picker holds the click handler it was
      // mounted with, so the `input` captured in that closure is whatever the
      // field held when the panel opened. Inserting into it replaced the emoji
      // you had just picked instead of appending to it; the DOM value is always
      // the current one.
      const current = el?.value ?? '';
      const caret = el?.selectionStart ?? current.length;
      const next = `${current.slice(0, caret)}${text}${current.slice(caret)}`.slice(
        0,
        MAX_MESSAGE_LENGTH
      );
      setInput(next);
      const nextCaret = Math.min(caret + text.length, next.length);
      requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(nextCaret, nextCaret);
        refreshMention(next, nextCaret);
      });
    },
    [refreshMention]
  );

  // Stable, so memoised rows are not all re-rendered by a new arrow each pass.
  const mentionUser = useCallback(
    (username: string) => insertAtCaret(`@${username} `),
    [insertAtCaret]
  );

  const chooseMention = useCallback(
    (target: MentionTarget) => {
      if (!mention) return;
      const { text, caret } = applyMention(input, mention, target.username);
      const clipped = text.slice(0, MAX_MESSAGE_LENGTH);
      setInput(clipped);
      setMention(null);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        const at = Math.min(caret, clipped.length);
        inputRef.current?.setSelectionRange(at, at);
      });
    },
    [input, mention]
  );

  // Chat has no server behind it: a message broadcast while we are off the
  // channel reaches nobody, and nothing replays it later. It used to be added to
  // our own list regardless, as if it had gone. Now it stays in the composer
  // with a note, and sending again once we are back is the retry.
  const [notSent, setNotSent] = useState(false);
  const online = connectionStatus === 'connected';
  useEffect(() => {
    if (online) setNotSent(false);
  }, [online]);

  const handleSend = useCallback(() => {
    const msg = input.trim();
    if (!msg) return;
    if (!online) {
      setNotSent(true);
      return;
    }
    sendChatMessage(msg, replyTo);
    setInput('');
    setReplyTo(null);
    setMention(null);
  }, [input, online, replyTo, sendChatMessage]);

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (mentionOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIndex((i) => (i + 1) % mentionMatches.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIndex((i) => (i - 1 + mentionMatches.length) % mentionMatches.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        chooseMention(mentionMatches[activeIndex]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMention(null);
        return;
      }
    }
    if (e.key === 'Escape' && replyTo) {
      e.preventDefault();
      setReplyTo(null);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  // ─── Desktop notification toggle ───────────────────────────────────────────
  // Read in an effect, not during render: both values come from browser APIs
  // the server can't see, and reading them inline would break hydration.
  const [permission, setPermission] = useState<NotificationPermissionState>('unsupported');
  const [notifyEnabled, setNotifyEnabled] = useState(false);
  useEffect(() => {
    setPermission(notificationPermission());
    setNotifyEnabled(desktopNotificationsEnabled());
  }, []);

  const notifyingOn = permission === 'granted' && notifyEnabled;
  const handleNotifyToggle = useCallback(async () => {
    if (permission === 'default') {
      const result = await requestNotificationPermission();
      setPermission(result);
      if (result === 'granted') {
        setDesktopNotificationsEnabled(true);
        setNotifyEnabled(true);
      }
      return;
    }
    if (permission !== 'granted') return; // denied at the browser level
    const next = !notifyEnabled;
    setDesktopNotificationsEnabled(next);
    setNotifyEnabled(next);
  }, [permission, notifyEnabled]);

  const notifyTitle =
    permission === 'denied'
      ? 'Notifications are blocked for this site in your browser settings'
      : permission === 'default'
        ? 'Get notified when the tab is in the background'
        : notifyingOn
          ? 'Background notifications on'
          : 'Background notifications off';

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-border shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <MessageSquare size={13} className="text-muted-foreground" />
          <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
            Chat
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <HoldButton />
          {permission !== 'unsupported' && (
            <button
              type="button"
              onClick={handleNotifyToggle}
              disabled={permission === 'denied'}
              title={notifyTitle}
              aria-label={notifyTitle}
              aria-pressed={notifyingOn}
              className={`shrink-0 tap-44 p-1 rounded-lg transition-colors duration-150 disabled:opacity-40 disabled:cursor-not-allowed ${
                notifyingOn ? 'text-primary' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {notifyingOn ? <Bell size={13} /> : <BellOff size={13} />}
            </button>
          )}
        </div>
      </div>

      {/* Messages */}
      <div className="relative flex-1 min-h-0">
        <div
          ref={listRef}
          onScroll={handleScroll}
          className="h-full overflow-y-auto scrollbar-thin px-3 py-2 space-y-3"
        >
          {chatMessages.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full gap-3 text-center px-6">
              <MessageSquare size={28} className="text-muted-foreground opacity-40" />
              <p className="text-xs text-muted-foreground">No messages yet</p>
              <p className="text-[10px] text-muted-foreground/70 leading-relaxed">
                Swipe a message left to reply, hold it to react, and type @ to ping someone.
              </p>
            </div>
          ) : (
            chatMessages.map((msg) => (
              <ChatMessageRow
                key={`msg-${msg.id}`}
                message={msg}
                isSelf={msg.userId === myId}
                myUserId={myId}
                mentionTargets={mentionTargets}
                pingsMe={msg.userId !== myId && mentionsUser(msg.mentions, myId)}
                highlighted={highlightId === msg.id}
                onReply={startReply}
                onReact={toggleReaction}
                onJumpToQuoted={jumpToQuoted}
                onMentionUser={mentionUser}
                onDeleteForMe={handleDeleteForMe}
                onDeleteForEveryone={deleteMessageForEveryone}
                registerEl={registerEl}
              />
            ))
          )}
          <div ref={bottomRef} />
        </div>

        {/* Only shown when new messages landed off-screen while reading back. */}
        {missedBelow > 0 && (
          <button
            type="button"
            onClick={() => scrollToBottom()}
            className="absolute bottom-2 left-1/2 -translate-x-1/2 inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-[10px] font-semibold text-foreground shadow-lg fade-in-up"
          >
            <ArrowDown size={11} className="text-primary" />
            {missedBelow} new {missedBelow === 1 ? 'message' : 'messages'}
          </button>
        )}
      </div>

      {/* Composer */}
      <div className="px-3 pb-3 pt-2 border-t border-border shrink-0">
        {features.aiStatus === 'thinking' && (
          <p className="mb-2 flex items-center gap-1.5 text-[10px] text-violet-300 fade-in-up">
            <Sparkles size={11} className="animate-pulse" /> SyncFlix AI is thinking...
          </p>
        )}
        {missed && (
          <div className="mb-2 rounded-xl border border-violet-400/30 bg-gradient-to-br from-violet-500/15 to-primary/5 px-3 py-2 fade-in-up">
            <div className="flex items-center gap-2">
              <Sparkles size={12} className="shrink-0 text-violet-300" />
              {catchUpText ? (
                <span className="text-[10px] font-semibold text-violet-300">
                  While you were away
                </span>
              ) : (
                <button
                  type="button"
                  onClick={runCatchUp}
                  disabled={catchingUp}
                  className="text-[11px] font-semibold text-foreground hover:text-violet-200 disabled:opacity-70"
                >
                  {catchingUp ? (
                    <span className="inline-flex items-center gap-1.5">
                      <Loader2 size={11} className="animate-spin" /> Catching you up...
                    </span>
                  ) : (
                    `Catch me up on ${missed.length} messages`
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={() => setMissed(null)}
                aria-label="Dismiss"
                className="ml-auto shrink-0 text-muted-foreground hover:text-foreground"
              >
                <X size={12} />
              </button>
            </div>
            {catchUpText && (
              <p className="mt-1 text-[11px] leading-relaxed text-foreground">
                <AppleEmojiText text={catchUpText} size={12} />
              </p>
            )}
          </div>
        )}
        {notSent && !online && (
          <p role="status" className="mb-2 text-[10px] text-[var(--status-warning)] fade-in-up">
            Not sent - you&apos;re not connected to the room. Send it again once you&apos;re back.
          </p>
        )}
        {replyTo && (
          <div className="flex items-stretch gap-1.5 mb-2 rounded-lg overflow-hidden bg-muted/60">
            <span className="w-0.5 shrink-0 bg-primary" />
            <div className="min-w-0 flex-1 py-1.5">
              <p className="text-[10px] font-semibold text-primary truncate">
                Replying to{' '}
                {replyTo.userId === myId ? (
                  'yourself'
                ) : (
                  <AppleEmojiText text={replyTo.username} size={11} />
                )}
              </p>
              <p className="text-[10px] text-muted-foreground truncate">
                <AppleEmojiText text={replyTo.message} size={11} />
              </p>
            </div>
            <button
              type="button"
              onClick={() => setReplyTo(null)}
              aria-label="Cancel reply"
              className="shrink-0 px-2 text-muted-foreground hover:text-foreground transition-colors"
            >
              <X size={13} />
            </button>
          </div>
        )}

        <div className="relative">
          {mentionOpen && (
            <div className="absolute bottom-full left-0 right-0 mb-2 max-h-44 overflow-y-auto scrollbar-thin rounded-xl border border-border bg-card shadow-xl z-30 fade-in-up">
              {mentionMatches.map((target, i) => (
                <button
                  key={`mention-${target.userId}`}
                  type="button"
                  // mousedown, not click: the input's blur would otherwise tear
                  // the popup down before the click ever landed.
                  onMouseDown={(e) => {
                    e.preventDefault();
                    chooseMention(target);
                  }}
                  onMouseEnter={() => setMentionIndex(i)}
                  className={`w-full flex items-center gap-2 px-3 py-2 text-left transition-colors ${
                    i === activeIndex ? 'bg-muted' : 'hover:bg-muted/50'
                  }`}
                >
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-secondary text-[9px] font-bold uppercase text-foreground">
                    {target.userId === MENTION_EVERYONE ? (
                      <AtSign size={11} className="text-primary" />
                    ) : target.userId === AI_USER_ID ? (
                      <Sparkles size={12} className="text-violet-300" />
                    ) : (
                      target.username.slice(0, 2)
                    )}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold text-foreground truncate">
                      {target.userId === AI_USER_ID ? (
                        'ai'
                      ) : (
                        <AppleEmojiText text={target.username} size={13} />
                      )}
                    </span>
                    {target.userId === MENTION_EVERYONE && (
                      <span className="block text-[9px] text-muted-foreground">
                        Ping everyone in the room
                      </span>
                    )}
                    {target.userId === AI_USER_ID && (
                      <span className="block text-[9px] text-muted-foreground">
                        Ask SyncFlix AI anything
                      </span>
                    )}
                  </span>
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center gap-2 bg-input border border-border rounded-xl px-3 py-2 focus-within:border-ring focus-within:ring-1 focus-within:ring-ring transition-all duration-150">
            <AppleEmojiInput
              ref={inputRef}
              wrapperClassName="flex-1 min-w-0"
              type="text"
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                refreshMention(e.target.value, e.target.selectionStart);
              }}
              onKeyUp={(e) => refreshMention(e.currentTarget.value, e.currentTarget.selectionStart)}
              onClick={(e) => refreshMention(e.currentTarget.value, e.currentTarget.selectionStart)}
              onBlur={() => setMention(null)}
              onKeyDown={handleKeyDown}
              placeholder={replyTo ? `Reply to ${replyTo.username}...` : 'Message... (try @ai)'}
              maxLength={MAX_MESSAGE_LENGTH}
              // text-base below sm keeps iOS from zooming the room in the
              // moment this is focused; see .input-field for the full note.
              className="bg-transparent text-base sm:text-xs text-foreground placeholder:text-muted-foreground outline-none"
            />
            <button
              type="button"
              onClick={() => insertAtCaret('@')}
              aria-label="Mention someone"
              className="shrink-0 tap-44 p-1 rounded-lg text-muted-foreground hover:text-primary transition-all duration-150 active:scale-95"
            >
              <AtSign size={14} />
            </button>
            {/* Stays open across picks: a message often wants a run of emoji,
                and reopening the panel for each one is the slow way to type. */}
            <EmojiPickerButton
              onEmojiSelect={(emoji) => insertAtCaret(emoji)}
              closeOnSelect={false}
            />
            <button
              type="button"
              onClick={handleSend}
              disabled={!input.trim()}
              className="shrink-0 tap-44 p-1 rounded-lg text-muted-foreground hover:text-primary disabled:opacity-30 transition-all duration-150 active:scale-95"
              aria-label="Send message"
            >
              <Send size={13} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
