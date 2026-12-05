'use client';

/**
 * The parts of chat that sit beside the messages themselves.
 *
 * ─── Typing ────────────────────────────────────────────────────────────────
 * "Aarav is typing…". The composer reports keystrokes; at most one CHAT_TYPING
 * goes out every few seconds while they keep coming, and a stop is announced
 * the moment the message is sent or the field is emptied. A listener never
 * waits on that stop: every "typing" it hears expires on its own, so someone
 * who closes the tab mid-sentence does not type forever on everyone's screen.
 *
 * ─── Polls ─────────────────────────────────────────────────────────────────
 * A poll is a chat message (see ChatPoll). Votes are events that carry the
 * resulting choice, applied optimistically here and again on the echo.
 *
 * ─── Pictures ──────────────────────────────────────────────────────────────
 * The media manager (services/chatMedia) is owned here so it lives exactly as
 * long as the room does.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { ChatMessage, ChatPoll, PresenceUser } from '@/types/room';
import type { RealtimeChannel } from '@/services/realtimeService';
import { createChatMediaManager, type ChatMediaManager } from '@/services/chatMedia';

/** While typing continues, say so again this often. */
const TYPING_RESEND_MS = 2500;
/** A "typing" heard this long ago, with nothing since, has stopped. */
const TYPING_EXPIRE_MS = 5000;

export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 4;
export const POLL_QUESTION_MAX = 120;
export const POLL_OPTION_MAX = 60;

export interface TypingUser {
  userId: string;
  username: string;
}

export interface ChatExtras {
  /** Other people typing right now, in the order they started. */
  typingUsers: TypingUser[];
  /** Tell the room we are (or have stopped) typing. Cheap to call per keystroke. */
  notifyTyping: (active: boolean) => void;
  /** Pick an option, or pass null to take our vote back. */
  votePoll: (messageId: string, option: number | null) => void;
  /** End one of our own polls. */
  closePoll: (messageId: string) => void;
  media: ChatMediaManager;
}

/** Validates poll options off the wire, or from the composer. */
export function readPollOptions(raw: unknown): string[] | null {
  if (!raw || typeof raw !== 'object') return null;
  const options = (raw as { options?: unknown }).options;
  if (!Array.isArray(options)) return null;
  const clean = options
    .filter((o): o is string => typeof o === 'string')
    .map((o) => o.replace(/\s+/g, ' ').trim().slice(0, POLL_OPTION_MAX))
    .filter(Boolean);
  if (clean.length !== options.length) return null;
  if (clean.length < POLL_MIN_OPTIONS || clean.length > POLL_MAX_OPTIONS) return null;
  return clean;
}

function withVote(
  messages: ChatMessage[],
  messageId: string,
  userId: string,
  option: number | null
): ChatMessage[] {
  let changed = false;
  const next = messages.map((msg) => {
    const poll = msg.poll;
    if (msg.id !== messageId || !poll || poll.closed || msg.deleted) return msg;
    if (option !== null && (option < 0 || option >= poll.options.length)) return msg;
    const had = poll.votes[userId];
    if ((option === null && had === undefined) || had === option) return msg;
    changed = true;
    const votes = { ...poll.votes };
    if (option === null) delete votes[userId];
    else votes[userId] = option;
    const updated: ChatPoll = { ...poll, votes };
    return { ...msg, poll: updated };
  });
  return changed ? next : messages;
}

function withPollClosed(messages: ChatMessage[], messageId: string, byUserId: string) {
  let changed = false;
  const next = messages.map((msg) => {
    if (msg.id !== messageId || !msg.poll || msg.poll.closed || msg.userId !== byUserId) return msg;
    changed = true;
    return { ...msg, poll: { ...msg.poll, closed: true } };
  });
  return changed ? next : messages;
}

interface Deps {
  channelRef: MutableRefObject<RealtimeChannel | null>;
  /** Changes whenever a new channel object is built, so we re-subscribe. */
  channelEpoch: unknown;
  selfId: string;
  roster: PresenceUser[];
  chatMessagesRef: MutableRefObject<ChatMessage[]>;
  setChatMessages: Dispatch<SetStateAction<ChatMessage[]>>;
}

export function useChatExtras(d: Deps): ChatExtras {
  const depsRef = useRef(d);
  depsRef.current = d;

  const [media] = useState<ChatMediaManager>(createChatMediaManager);

  // ─── Typing: hearing it ────────────────────────────────────────────────────
  const [typing, setTyping] = useState<TypingUser[]>([]);
  const expiry = useRef(new Map<string, number>());

  const stopTyping = useCallback((userId: string) => {
    const timer = expiry.current.get(userId);
    if (timer !== undefined) window.clearTimeout(timer);
    expiry.current.delete(userId);
    setTyping((prev) =>
      prev.some((u) => u.userId === userId) ? prev.filter((u) => u.userId !== userId) : prev
    );
  }, []);

  useEffect(() => {
    const channel = d.channelRef.current;
    if (!channel) return;
    media.attach(channel, d.selfId);

    const offTyping = channel.subscribe('CHAT_TYPING', (payload, userId, username) => {
      if (!userId || userId === depsRef.current.selfId) return;
      if (payload.active !== true) {
        stopTyping(userId);
        return;
      }
      const previous = expiry.current.get(userId);
      if (previous !== undefined) window.clearTimeout(previous);
      expiry.current.set(
        userId,
        window.setTimeout(() => stopTyping(userId), TYPING_EXPIRE_MS)
      );
      setTyping((prev) =>
        prev.some((u) => u.userId === userId) ? prev : [...prev, { userId, username }]
      );
    });
    // Their message arriving is the end of them typing it.
    const offMessage = channel.subscribe('CHAT_MESSAGE', (_payload, userId) => stopTyping(userId));
    const offVote = channel.subscribe('POLL_VOTE', (payload, userId) => {
      const messageId = typeof payload.messageId === 'string' ? payload.messageId : '';
      const option =
        payload.option === null
          ? null
          : Number.isInteger(payload.option)
            ? (payload.option as number)
            : undefined;
      if (!messageId || !userId || option === undefined) return;
      depsRef.current.setChatMessages((prev) => withVote(prev, messageId, userId, option));
    });
    const offClose = channel.subscribe('POLL_CLOSE', (payload, userId) => {
      const messageId = typeof payload.messageId === 'string' ? payload.messageId : '';
      if (!messageId) return;
      depsRef.current.setChatMessages((prev) => withPollClosed(prev, messageId, userId));
    });
    const timers = expiry.current;
    return () => {
      offTyping();
      offMessage();
      offVote();
      offClose();
      media.detach();
      timers.forEach((t) => window.clearTimeout(t));
      timers.clear();
      setTyping([]);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.channelEpoch, d.selfId, media, stopTyping]);

  // Someone who has left the room is not typing, whatever we last heard.
  const typingUsers = useMemo(() => {
    const present = new Set(d.roster.map((u) => u.userId));
    const here = typing.filter((u) => present.has(u.userId));
    return here.length === typing.length ? typing : here;
  }, [typing, d.roster]);

  // ─── Typing: saying it ─────────────────────────────────────────────────────
  const lastTypingSent = useRef(0);
  const notifyTyping = useCallback((active: boolean) => {
    const channel = depsRef.current.channelRef.current;
    if (!channel) return;
    const now = Date.now();
    if (active) {
      if (now - lastTypingSent.current < TYPING_RESEND_MS) return;
      lastTypingSent.current = now;
      channel.broadcast('CHAT_TYPING', { active: true });
    } else if (lastTypingSent.current && now - lastTypingSent.current < TYPING_EXPIRE_MS) {
      // Only worth saying if anyone could still be showing us as typing.
      lastTypingSent.current = 0;
      channel.broadcast('CHAT_TYPING', { active: false });
    } else {
      lastTypingSent.current = 0;
    }
  }, []);

  // ─── Polls ─────────────────────────────────────────────────────────────────
  const votePoll = useCallback((messageId: string, option: number | null) => {
    const deps = depsRef.current;
    const target = deps.chatMessagesRef.current.find((m) => m.id === messageId);
    if (!target?.poll || target.poll.closed || target.deleted) return;
    deps.setChatMessages((prev) => withVote(prev, messageId, deps.selfId, option));
    deps.channelRef.current?.broadcast('POLL_VOTE', { messageId, option });
  }, []);

  const closePoll = useCallback((messageId: string) => {
    const deps = depsRef.current;
    const target = deps.chatMessagesRef.current.find((m) => m.id === messageId);
    if (!target?.poll || target.poll.closed || target.userId !== deps.selfId) return;
    deps.setChatMessages((prev) => withPollClosed(prev, messageId, deps.selfId));
    deps.channelRef.current?.broadcast('POLL_CLOSE', { messageId });
  }, []);

  return useMemo(
    () => ({ typingUsers, notifyTyping, votePoll, closePoll, media }),
    [typingUsers, notifyTyping, votePoll, closePoll, media]
  );
}
