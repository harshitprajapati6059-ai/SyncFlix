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
  BarChart3,
  Bell,
  BellOff,
  ImageIcon,
  Loader2,
  MessageSquare,
  Plus,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { useRoom } from '@/context/RoomContext';
import type { ChatImageRef, ChatMessage, ChatReplyRef } from '@/types/room';
import type { TypingUser } from '@/context/chatExtras';
import { prepareChatImage, type PreparedImage } from '@/services/chatMedia';
import { chatPreviewText } from '@/utils/chatPreview';
import { ImageLightbox } from './ChatImage';
import PollComposer from './PollComposer';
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

/** A picture chosen but not yet sent. */
interface PendingImage {
  prepared: PreparedImage;
  /** blob: URL for the composer's own preview. Revoked when it goes. */
  previewUrl: string;
}

/** The first picture in a paste or a drop, if there is one. */
function imageFileIn(data: DataTransfer | null): File | null {
  if (!data) return null;
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) return file;
    }
  }
  for (const file of Array.from(data.files ?? [])) {
    if (file.type.startsWith('image/')) return file;
  }
  return null;
}

/** True when a drag is carrying files, as opposed to selected text or a link. */
const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes('Files');

function typingLabel(users: TypingUser[]): string {
  if (users.length === 1) return `${users[0].username} is typing`;
  if (users.length === 2) return `${users[0].username} and ${users[1].username} are typing`;
  return `${users[0].username} and ${users.length - 1} others are typing`;
}

/** "Aarav is typing" with the three dots, as the last thing in the conversation. */
function TypingRow({ users }: { users: TypingUser[] }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center gap-2 px-1 text-[10px] font-medium text-muted-foreground fade-in-up"
    >
      <span className="inline-flex items-center gap-[3px] rounded-full bg-muted px-2.5 py-2 text-muted-foreground">
        <span className="typing-dot" />
        <span className="typing-dot" />
        <span className="typing-dot" />
      </span>
      <span className="min-w-0 truncate">
        <AppleEmojiText text={typingLabel(users)} size={12} />
      </span>
    </div>
  );
}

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
    chat,
  } = useRoom();
  const { typingUsers, notifyTyping, votePoll, closePoll, media } = chat;
  // Off the channel a broadcast falls back to a web request per event, which
  // is no way to say "typing". Read through a ref by the keystroke handlers.
  const onlineRef = useRef(connectionStatus === 'connected');
  onlineRef.current = connectionStatus === 'connected';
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

  // Someone starting to type adds a row at the foot of the list. Follow it the
  // way a message is followed: only if you were already down there.
  const someoneTyping = typingUsers.length > 0;
  useEffect(() => {
    if (someoneTyping && atBottomRef.current) scrollToBottom('smooth');
  }, [someoneTyping, scrollToBottom]);

  // The list changes height without a message arriving: a phone's keyboard
  // opening takes half of it, the reply bar and the poll form each take a
  // slice. Whoever was reading the latest message should still be reading it
  // afterwards, not looking at whatever is now half a screen further up.
  useEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (!atBottomRef.current) return;
      list.scrollTop = list.scrollHeight;
      lastScrollTopRef.current = list.scrollTop;
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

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
      // A picture or a poll has no text of its own to quote.
      message: chatPreviewText(message),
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
      if (next.trim() && onlineRef.current) notifyTyping(true);
      const nextCaret = Math.min(caret + text.length, next.length);
      requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(nextCaret, nextCaret);
        refreshMention(next, nextCaret);
      });
    },
    [refreshMention, notifyTyping]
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

  // ─── Pictures ──────────────────────────────────────────────────────────────
  const [pendingImage, setPendingImage] = useState<PendingImage | null>(null);
  const [preparingImage, setPreparingImage] = useState(false);
  const [lightbox, setLightbox] = useState<ChatImageRef | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  /** Bumped per pick, so a slow decode that was replaced or cancelled is dropped. */
  const pickSeq = useRef(0);

  const clearPendingImage = useCallback(() => {
    pickSeq.current += 1;
    setPreparingImage(false);
    setPendingImage((current) => {
      if (current) URL.revokeObjectURL(current.previewUrl);
      return null;
    });
  }, []);

  // The preview URL is ours to release if the panel goes with a picture in hand.
  const pendingRef = useRef<PendingImage | null>(null);
  pendingRef.current = pendingImage;
  useEffect(
    () => () => {
      if (pendingRef.current) URL.revokeObjectURL(pendingRef.current.previewUrl);
    },
    []
  );

  const attachImage = useCallback(async (file: Blob) => {
    const seq = ++pickSeq.current;
    setPreparingImage(true);
    try {
      const prepared = await prepareChatImage(file);
      if (seq !== pickSeq.current) return;
      const previewUrl = URL.createObjectURL(prepared.blob);
      setPendingImage((current) => {
        if (current) URL.revokeObjectURL(current.previewUrl);
        return { prepared, previewUrl };
      });
      inputRef.current?.focus();
    } catch (err) {
      if (seq !== pickSeq.current) return;
      toast.error(
        err instanceof Error && err.message === 'too-large'
          ? 'That picture is too large to send.'
          : "Couldn't read that picture. Try a JPG or PNG."
      );
    } finally {
      if (seq === pickSeq.current) setPreparingImage(false);
    }
  }, []);

  const handlePaste = useCallback(
    (e: React.ClipboardEvent<HTMLInputElement>) => {
      // Copying from a spreadsheet or a document puts a picture of the text on
      // the clipboard beside the text itself. Someone pasting that wants the
      // words, so a picture only counts when it is all there is.
      if (e.clipboardData.getData('text/plain').trim()) return;
      const file = imageFileIn(e.clipboardData);
      if (!file) return; // nothing we take: the field handles it
      e.preventDefault();
      void attachImage(file);
    },
    [attachImage]
  );

  // Dropping a picture anywhere on the panel attaches it. The counter is what
  // makes the highlight survive the pointer crossing child elements, each of
  // which fires its own enter and leave.
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      const file = imageFileIn(e.dataTransfer);
      if (file) void attachImage(file);
      else toast.error('Only pictures can be dropped into chat.');
    },
    [attachImage]
  );

  // ─── The + menu and the poll form ──────────────────────────────────────────
  const [attachOpen, setAttachOpen] = useState(false);
  const [pollOpen, setPollOpen] = useState(false);
  const attachRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!attachOpen) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (!attachRef.current?.contains(e.target as Node)) setAttachOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setAttachOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [attachOpen]);

  const sendPoll = useCallback(
    (question: string, options: string[]) => {
      if (!online) {
        setNotSent(true);
        return;
      }
      sendChatMessage(question, null, { poll: { options } });
      setPollOpen(false);
      inputRef.current?.focus();
    },
    [online, sendChatMessage]
  );

  const handleSend = useCallback(() => {
    const msg = input.trim();
    if (!msg && !pendingImage) return;
    // The picture is a moment from ready. Sending now would post the caption
    // alone and leave the picture behind in the composer.
    if (preparingImage) return;
    if (!online) {
      setNotSent(true);
      return;
    }
    if (pendingImage) {
      const { prepared } = pendingImage;
      sendChatMessage(msg, replyTo, {
        image: {
          ref: {
            w: prepared.w,
            h: prepared.h,
            size: prepared.blob.size,
            mime: prepared.mime,
            thumb: prepared.thumb,
          },
          blob: prepared.blob,
        },
      });
      clearPendingImage();
    } else {
      sendChatMessage(msg, replyTo);
    }
    notifyTyping(false);
    setInput('');
    setReplyTo(null);
    setMention(null);
  }, [
    input,
    online,
    replyTo,
    sendChatMessage,
    pendingImage,
    preparingImage,
    clearPendingImage,
    notifyTyping,
  ]);

  // A vote cast while cut off from the room would show here and nowhere else,
  // and nothing would ever reconcile the two tallies.
  const voteIfOnline = useCallback(
    (messageId: string, option: number | null) => {
      if (!online) {
        toast.error("You're not connected to the room. Try again in a moment.", {
          id: 'poll-offline',
        });
        return;
      }
      votePoll(messageId, option);
    },
    [online, votePoll]
  );
  const closePollIfOnline = useCallback(
    (messageId: string) => {
      if (!online) {
        toast.error("You're not connected to the room. Try again in a moment.", {
          id: 'poll-offline',
        });
        return;
      }
      closePoll(messageId);
    },
    [online, closePoll]
  );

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

  const canSend = Boolean(input.trim() || pendingImage) && !preparingImage;

  return (
    <div
      className="relative flex flex-col h-full overflow-hidden"
      onDragEnter={(e) => {
        if (!hasFiles(e)) return;
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (hasFiles(e)) e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (!hasFiles(e)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={handleDrop}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-40 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary bg-background/90 text-primary fade-in">
          <ImageIcon size={26} />
          <span className="text-xs font-semibold">Drop a picture to send it</span>
        </div>
      )}
      {lightbox && (
        <ImageLightbox image={lightbox} media={media} onClose={() => setLightbox(null)} />
      )}
      {/* Header */}
      {/* data-chat-header: on a phone it steps aside while the keyboard is
          up - see tailwind.css. */}
      <div
        data-chat-header
        className="flex items-center justify-between gap-2 px-4 py-3 border-b border-border shrink-0"
      >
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
          {chatMessages.length === 0 && !someoneTyping ? (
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
                media={media}
                onOpenImage={setLightbox}
                onVotePoll={voteIfOnline}
                onClosePoll={closePollIfOnline}
                registerEl={registerEl}
              />
            ))
          )}
          {someoneTyping && <TypingRow users={typingUsers} />}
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

        {pollOpen && <PollComposer onSubmit={sendPoll} onCancel={() => setPollOpen(false)} />}

        {(pendingImage || preparingImage) && (
          <div className="mb-2 flex items-center gap-2.5 rounded-xl border border-border bg-muted/60 p-1.5 fade-in-up">
            <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-black/30">
              {pendingImage ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={pendingImage.previewUrl}
                  alt="Picture ready to send"
                  className="h-full w-full object-cover"
                />
              ) : (
                <span className="absolute inset-0 flex items-center justify-center">
                  <Loader2 size={16} className="animate-spin text-muted-foreground" />
                </span>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-semibold text-foreground">
                {pendingImage ? 'Picture ready' : 'Getting the picture ready...'}
              </p>
              <p className="text-[10px] leading-snug text-muted-foreground">
                {pendingImage
                  ? 'Add a caption or just press send. It goes straight to the room, never to a server.'
                  : 'One moment'}
              </p>
            </div>
            <button
              type="button"
              onClick={clearPendingImage}
              aria-label="Remove picture"
              className="shrink-0 tap-44 p-1.5 rounded-lg text-muted-foreground hover:text-foreground transition-colors"
            >
              <X size={14} />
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

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            tabIndex={-1}
            aria-hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              // Cleared so picking the same picture twice in a row still fires.
              e.target.value = '';
              if (file) void attachImage(file);
            }}
          />

          <div className="flex items-center gap-1.5 sm:gap-2 bg-input border border-border rounded-xl pl-1.5 pr-2 sm:pl-2 sm:pr-3 py-1 sm:py-2 focus-within:border-ring focus-within:ring-1 focus-within:ring-ring transition-all duration-150">
            <div ref={attachRef} className="relative shrink-0">
              <button
                type="button"
                onClick={() => setAttachOpen((open) => !open)}
                aria-label="Add a picture or a poll"
                aria-haspopup="menu"
                aria-expanded={attachOpen}
                className={`tap-44 p-1 rounded-lg transition-all duration-150 active:scale-95 ${
                  attachOpen ? 'text-primary' : 'text-muted-foreground hover:text-primary'
                }`}
              >
                <Plus
                  size={16}
                  className={`transition-transform duration-150 ${attachOpen ? 'rotate-45' : ''}`}
                />
              </button>
              {attachOpen && (
                <div
                  role="menu"
                  className="absolute bottom-full left-0 mb-2 w-44 overflow-hidden rounded-xl border border-border bg-card py-1 shadow-xl z-30 fade-in-up"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAttachOpen(false);
                      fileInputRef.current?.click();
                    }}
                    className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left text-xs font-medium text-foreground hover:bg-muted transition-colors"
                  >
                    <ImageIcon size={14} className="shrink-0 text-primary" />
                    Photo
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAttachOpen(false);
                      setPollOpen(true);
                    }}
                    className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left text-xs font-medium text-foreground hover:bg-muted transition-colors"
                  >
                    <BarChart3 size={14} className="shrink-0 text-primary" />
                    Poll
                  </button>
                  {/* On a phone the @ button gives its place in the row to
                      the text field, and lives here instead. */}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAttachOpen(false);
                      insertAtCaret('@');
                    }}
                    className="flex sm:hidden w-full items-center gap-2.5 px-3 py-2.5 text-left text-xs font-medium text-foreground hover:bg-muted transition-colors"
                  >
                    <AtSign size={14} className="shrink-0 text-primary" />
                    Mention
                  </button>
                </div>
              )}
            </div>
            <AppleEmojiInput
              ref={inputRef}
              wrapperClassName="flex-1 min-w-0"
              type="text"
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                if (onlineRef.current) notifyTyping(e.target.value.trim() !== '');
                refreshMention(e.target.value, e.target.selectionStart);
              }}
              onPaste={handlePaste}
              enterKeyHint="send"
              autoComplete="off"
              onKeyUp={(e) => refreshMention(e.currentTarget.value, e.currentTarget.selectionStart)}
              onClick={(e) => refreshMention(e.currentTarget.value, e.currentTarget.selectionStart)}
              onBlur={() => {
                setMention(null);
                notifyTyping(false);
              }}
              onKeyDown={handleKeyDown}
              placeholder={
                pendingImage
                  ? 'Add a caption...'
                  : replyTo
                    ? `Reply to ${replyTo.username}...`
                    : 'Message... (try @ai)'
              }
              maxLength={MAX_MESSAGE_LENGTH}
              // text-base below sm keeps iOS from zooming the room in the
              // moment this is focused; see .input-field for the full note.
              className="bg-transparent text-base sm:text-xs text-foreground placeholder:text-muted-foreground outline-none"
            />
            <button
              type="button"
              onClick={() => insertAtCaret('@')}
              aria-label="Mention someone"
              className="hidden sm:block shrink-0 tap-44 p-1 rounded-lg text-muted-foreground hover:text-primary transition-all duration-150 active:scale-95"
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
              // Keeps focus in the field: on a phone, a button taking focus
              // closes the keyboard after every single message.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                handleSend();
                inputRef.current?.focus();
              }}
              disabled={!canSend}
              className={`shrink-0 tap-44 p-1 rounded-lg disabled:opacity-30 transition-all duration-150 active:scale-95 ${
                canSend ? 'text-primary' : 'text-muted-foreground'
              }`}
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
