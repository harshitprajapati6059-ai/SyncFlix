'use client';

/**
 * Two room features that sit on top of sync rather than inside it.
 *
 * ─── "BRB" holds ────────────────────────────────────────────────────────────
 * Anyone can hold the video for themselves - phone call, snack, doorbell. The
 * room pauses for everyone, the room says who it is waiting for, and when the
 * last person holding taps "I'm back" everyone gets the same 3-2-1 and playback
 * resumes from exactly where it stopped. Nobody has to type "wait!!" in chat,
 * and nobody has to remember to press play for the room.
 *
 * Only the host's client ever touches playback, through the same PAUSE / PLAY
 * events a host pressing the buttons would send. That keeps one authority on
 * the timeline (no two clients racing to resume), works under the host-only
 * lock (a viewer asks, the host's client acts), and needs nothing new from the
 * extension or either in-page player. A hold only auto-resumes a room it
 * actually paused: holding an already-paused room just shows who is away.
 *
 * ─── SyncFlix AI ───────────────────────────────────────────────────────────
 * "@ai <question>" in chat asks the room's co-watcher (see /api/ai). The asker's
 * client makes the request and posts the answer to everyone as an AI message,
 * so the room pays for one request, not one per viewer. Catch-up summaries are
 * local only: what you missed is your business.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import type { ChatMessage, PresenceUser, SyncEventType } from '@/types/room';
import type { RealtimeChannel } from '@/services/realtimeService';
import type { AiRequest, AiResponse } from '@/app/api/ai/route';

export const AI_USER_ID = 'syncflix-ai';
export const AI_USERNAME = 'SyncFlix AI';
/** "@ai" as its own word, anywhere in a message. */
export const AI_MENTION = /(^|\s)@ai\b/i;

/**
 * How long after the AI answers you that a plain reply still counts as talking
 * to it. Generous, because "nobody else has spoken since" is the real guard: a
 * person reading the answer and thinking it over for a few minutes is still in
 * that conversation.
 */
const AI_FOLLOW_UP_MS = 10 * 60 * 1000;

/**
 * Whether a message the user is about to send is meant for SyncFlix AI, even
 * without "@ai": it quotes (replies to) an AI message, or it comes straight
 * after the AI answered this same person - nobody else has spoken since - a
 * few minutes ago at most. That is how "idk, suggest something" right after
 * the AI asked "what are you in the mood for?" reaches it, while ordinary
 * room chat after an AI answer to someone else does not.
 */
export function addressesAi(
  text: string,
  history: ChatMessage[],
  selfId: string,
  replyTo: { userId: string } | null
): boolean {
  if (AI_MENTION.test(text)) return true;
  if (replyTo) return replyTo.userId === AI_USER_ID;
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m.deleted) continue;
    if (m.userId !== AI_USER_ID) return false;
    if (m.localOnly) return false; // an error note, not a conversation
    return m.replyTo?.userId === selfId && Date.now() - Date.parse(m.timestamp) < AI_FOLLOW_UP_MS;
  }
  return false;
}

const RESUME_COUNTDOWN_MS = 3000;
/** How long someone holding can be missing from the room before the hold lapses. */
const ABSENT_RELEASE_MS = 60_000;

export interface RoomHold {
  userId: string;
  username: string;
  since: number;
}

export type AiStatus = 'idle' | 'thinking' | 'unavailable';

export interface RoomFeatures {
  holds: RoomHold[];
  /** Epoch ms at which a hold-release countdown ends, or null. */
  resumeAt: number | null;
  holdingSelf: boolean;
  requestHold: () => void;
  releaseHold: () => void;
  /** Host only: drop every hold and resume now. */
  resumeAnyway: () => void;
  aiStatus: AiStatus;
  /** Ask the co-watcher; the answer lands in chat for everyone. */
  askAi: (question: string, replyToId?: string) => void;
  /**
   * An answer to this client's question is on its way. Whatever the user sends
   * meanwhile is part of that conversation, so it is queued for the AI too.
   */
  isAiBusy: () => boolean;
  /** Summarise these messages for us alone. Resolves to the text, or null. */
  catchUp: (messages: ChatMessage[]) => Promise<string | null>;
}

interface Deps {
  channelRef: MutableRefObject<RealtimeChannel | null>;
  /** Changes whenever a new channel object is built, so we re-subscribe. */
  channelEpoch: unknown;
  selfId: string;
  selfName: string;
  amHostRef: MutableRefObject<boolean>;
  roster: PresenceUser[];
  sampleRoomPosition: () => { currentTime: number; playing: boolean };
  broadcastEvent: (type: SyncEventType, payload: Record<string, unknown>) => void;
  deliverRemote: (type: SyncEventType, payload: Record<string, unknown>) => void;
  getVideo: () => {
    videoId: string | null;
    videoUrl: string | null;
    platform: string | null;
    title: string | null;
  };
  chatMessagesRef: MutableRefObject<ChatMessage[]>;
  appendChat: (msg: ChatMessage) => void;
}

let aiSeq = 0;

export function useRoomFeatures(d: Deps): RoomFeatures {
  const [holds, setHolds] = useState<RoomHold[]>([]);
  const holdsRef = useRef<RoomHold[]>([]);
  holdsRef.current = holds;
  const [resumeAt, setResumeAt] = useState<number | null>(null);
  const [aiStatus, setAiStatus] = useState<AiStatus>('idle');

  const depsRef = useRef(d);
  depsRef.current = d;

  /** Host bookkeeping: did a hold pause this room, and at what position. */
  const pausedByHold = useRef<{ currentTime: number } | null>(null);
  const resumeTimer = useRef<number | null>(null);

  const videoPayload = useCallback((currentTime: number) => {
    const v = depsRef.current.getVideo();
    return {
      currentTime,
      videoId: v.videoId,
      videoUrl: v.videoUrl,
      platform: v.platform,
    };
  }, []);

  /** Host: act on the hold list having changed. */
  const hostReact = useCallback(
    (next: RoomHold[]) => {
      const deps = depsRef.current;
      if (!deps.amHostRef.current) return;
      if (next.length > 0) {
        // Someone new is holding while a resume was counting down: stop it.
        if (resumeTimer.current !== null) {
          window.clearTimeout(resumeTimer.current);
          resumeTimer.current = null;
          deps.channelRef.current?.broadcast('HOLD_RESUME', { at: null });
        }
        if (pausedByHold.current) return; // already holding
        const now = deps.sampleRoomPosition();
        if (!now.playing) return; // nothing to pause; the banner still shows who is away
        pausedByHold.current = { currentTime: now.currentTime };
        const payload = videoPayload(now.currentTime);
        deps.broadcastEvent('PAUSE', payload);
        // Our own player: the channel's echo of our PAUSE is skipped for the
        // sender, which normally is the player that paused. Here nothing did.
        deps.deliverRemote('PAUSE', payload);
        return;
      }
      const held = pausedByHold.current;
      if (!held || resumeTimer.current !== null) return;
      const at = Date.now() + RESUME_COUNTDOWN_MS;
      deps.channelRef.current?.broadcast('HOLD_RESUME', { at });
      resumeTimer.current = window.setTimeout(() => {
        resumeTimer.current = null;
        pausedByHold.current = null;
        if (holdsRef.current.length > 0) return;
        const payload = videoPayload(held.currentTime);
        depsRef.current.broadcastEvent('PLAY', payload);
        depsRef.current.deliverRemote('PLAY', payload);
      }, RESUME_COUNTDOWN_MS);
    },
    [videoPayload]
  );

  const applyHolds = useCallback(
    (update: (prev: RoomHold[]) => RoomHold[]) => {
      const next = update(holdsRef.current);
      if (next === holdsRef.current) return;
      holdsRef.current = next;
      setHolds(next);
      hostReact(next);
    },
    [hostReact]
  );

  // ─── Wire ──────────────────────────────────────────────────────────────────
  useEffect(() => {
    const channel = d.channelRef.current;
    if (!channel) return;
    const offHold = channel.subscribe('PLAYBACK_HOLD', (payload, userId, username) => {
      const active = payload.active === true;
      applyHolds((prev) => {
        const has = prev.some((h) => h.userId === userId);
        if (active && !has) return [...prev, { userId, username, since: Date.now() }];
        if (!active && has) return prev.filter((h) => h.userId !== userId);
        return prev;
      });
    });
    const offResume = channel.subscribe('HOLD_RESUME', (payload) => {
      setResumeAt(typeof payload.at === 'number' ? payload.at : null);
    });
    const offAi = channel.subscribe('AI_MESSAGE', (payload, userId) => {
      if (userId === depsRef.current.selfId) return; // rendered locally already
      const text = typeof payload.message === 'string' ? payload.message.slice(0, 1200) : '';
      const id = typeof payload.id === 'string' ? payload.id : `ai-${Date.now()}`;
      if (!text) return;
      depsRef.current.appendChat(aiMessage(id, text, payload.replyToId, depsRef.current));
    });
    return () => {
      offHold();
      offResume();
      offAi();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.channelEpoch, applyHolds]);

  // A countdown banner clears itself once it has run out.
  useEffect(() => {
    if (resumeAt === null) return;
    const t = window.setTimeout(() => setResumeAt(null), Math.max(0, resumeAt - Date.now()) + 400);
    return () => window.clearTimeout(t);
  }, [resumeAt]);

  // Someone holding who has left the room isn't coming back to tap "I'm back".
  // But someone on BRB has very likely just locked their phone, and a sleeping
  // phone drops out of presence for a while - so absence only releases a hold
  // once it has lasted ABSENT_RELEASE_MS, re-checked against the live roster.
  const missingSince = useRef(new Map<string, number>());
  useEffect(() => {
    const present = new Set(d.roster.map((u) => u.userId));
    const now = Date.now();
    holds.forEach((h) => {
      if (present.has(h.userId)) missingSince.current.delete(h.userId);
      else if (!missingSince.current.has(h.userId)) missingSince.current.set(h.userId, now);
    });
  }, [d.roster, holds]);
  useEffect(() => {
    if (holds.length === 0) {
      missingSince.current.clear();
      return;
    }
    const t = window.setInterval(() => {
      const now = Date.now();
      applyHolds((prev) => {
        const next = prev.filter((h) => {
          const since = missingSince.current.get(h.userId);
          return since === undefined || now - since < ABSENT_RELEASE_MS;
        });
        return next.length === prev.length ? prev : next;
      });
    }, 5000);
    return () => window.clearInterval(t);
  }, [holds.length, applyHolds]);

  const holdingSelf = holds.some((h) => h.userId === d.selfId);

  // Someone who joined (or reloaded) after we started holding never heard the
  // original announcement. Holding is idempotent on receipt, so say it again
  // whenever the room changes shape.
  const rosterSize = d.roster.length;
  useEffect(() => {
    if (holdingSelf)
      depsRef.current.channelRef.current?.broadcast('PLAYBACK_HOLD', { active: true });
  }, [rosterSize, holdingSelf]);

  const requestHold = useCallback(() => {
    depsRef.current.channelRef.current?.broadcast('PLAYBACK_HOLD', { active: true });
  }, []);
  const releaseHold = useCallback(() => {
    depsRef.current.channelRef.current?.broadcast('PLAYBACK_HOLD', { active: false });
  }, []);
  const resumeAnyway = useCallback(() => {
    if (!depsRef.current.amHostRef.current) return;
    // Release on everyone's behalf; each client drops the holds it was shown.
    depsRef.current.channelRef.current?.broadcast('PLAYBACK_HOLD_CLEAR', {});
    applyHolds(() => []);
  }, [applyHolds]);

  useEffect(() => {
    const channel = d.channelRef.current;
    if (!channel) return;
    return channel.subscribe('PLAYBACK_HOLD_CLEAR', () => applyHolds(() => []));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.channelEpoch, applyHolds]);

  // ─── AI ────────────────────────────────────────────────────────────────────
  const callAi = useCallback(async (req: AiRequest): Promise<AiResponse & { status: number }> => {
    try {
      const res = await fetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req),
      });
      const body = (await res.json().catch(() => ({}))) as AiResponse;
      return { ...body, status: res.status };
    } catch {
      return { error: 'upstream', status: 0 };
    }
  }, []);

  const roomContext = useCallback((excludeId?: string): AiRequest['context'] => {
    const deps = depsRef.current;
    const v = deps.getVideo();
    const pos = deps.sampleRoomPosition();
    return {
      platform: v.platform,
      title: v.title,
      videoUrl: v.videoUrl,
      position: v.videoId ? pos.currentTime : null,
      playing: pos.playing,
      people: deps.roster.map((u) => u.username),
      chat: deps.chatMessagesRef.current
        // A bare picture has no words for the AI to read.
        .filter((m) => !m.deleted && !m.localOnly && m.id !== excludeId && m.message)
        // The server keeps the last 12 for a question; no sense uploading more.
        .slice(-12)
        .map((m) => ({
          u: m.username,
          m: m.message,
          ...(m.userId === AI_USER_ID ? { ai: true } : {}),
        })),
    };
  }, []);

  // One question in flight per client. Messages sent while it is pending are
  // queued (latest wins - the earlier ones are in the chat history it sends)
  // and asked once the answer is in, so the follow-up sees that answer.
  const aiBusyRef = useRef(false);
  const aiQueuedRef = useRef<{ question: string; replyToId?: string } | null>(null);
  const askAiRef = useRef<(question: string, replyToId?: string) => void>(() => {});
  const isAiBusy = useCallback(() => aiBusyRef.current, []);

  const askAi = useCallback(
    (question: string, replyToId?: string) => {
      const deps = depsRef.current;
      let q = question.replace(AI_MENTION, ' ').trim();
      if (!q) {
        // A bare "@ai" is a nudge: answer what this person said last, which
        // is what they're pointing at (it went unanswered, or they want more).
        const strip = (m: ChatMessage) => m.message.replace(AI_MENTION, ' ').trim();
        const mine = deps.chatMessagesRef.current.filter(
          (m) => m.userId === deps.selfId && !m.deleted && m.id !== replyToId && strip(m)
        );
        const last = mine[mine.length - 1];
        q = last ? strip(last) : 'Say hi and tell them what you can help with.';
      }
      if (aiBusyRef.current) {
        aiQueuedRef.current = { question, replyToId };
        return;
      }
      aiBusyRef.current = true;
      const next = () => {
        aiBusyRef.current = false;
        const queued = aiQueuedRef.current;
        aiQueuedRef.current = null;
        if (queued) askAiRef.current(queued.question, queued.replyToId);
      };
      setAiStatus('thinking');
      void callAi({
        task: 'ask',
        question: q,
        asker: deps.selfName,
        // The question itself goes separately, as the last turn.
        context: roomContext(replyToId),
      }).then((res) => {
        const id = `ai-${deps.selfId}-${Date.now()}-${aiSeq++}`;
        if (res.text) {
          setAiStatus('idle');
          deps.appendChat(aiMessage(id, res.text, replyToId, deps));
          deps.channelRef.current?.broadcast('AI_MESSAGE', {
            id,
            message: res.text,
            replyToId: replyToId ?? null,
          });
          next();
          return;
        }
        const note =
          res.error === 'not_configured'
            ? "I'm not switched on yet - the room's owner needs to add a free Gemini API key (GEMINI_API_KEY)."
            : res.error === 'rate_limited'
              ? "I'm getting a lot of questions right now. Try again in a minute."
              : "I couldn't come up with an answer just then. Try asking again.";
        setAiStatus(res.error === 'not_configured' ? 'unavailable' : 'idle');
        // Only the asker sees why there was no answer.
        deps.appendChat({ ...aiMessage(id, note, replyToId, deps), localOnly: true });
        next();
      });
    },
    [callAi, roomContext]
  );
  askAiRef.current = askAi;

  const catchUp = useCallback(
    async (messages: ChatMessage[]) => {
      const deps = depsRef.current;
      const ctx = roomContext() ?? {};
      ctx.chat = messages
        .filter((m) => !m.deleted && m.message)
        .slice(-40)
        .map((m) => ({ u: m.username, m: m.message, ...(m.ai ? { ai: true } : {}) }));
      const res = await callAi({ task: 'catchup', asker: deps.selfName, context: ctx });
      if (res.text) return res.text;
      if (res.error === 'not_configured') setAiStatus('unavailable');
      return null;
    },
    [callAi, roomContext]
  );

  return useMemo(
    () => ({
      holds,
      resumeAt,
      holdingSelf,
      requestHold,
      releaseHold,
      resumeAnyway,
      aiStatus,
      askAi,
      isAiBusy,
      catchUp,
    }),
    [
      holds,
      resumeAt,
      holdingSelf,
      requestHold,
      releaseHold,
      resumeAnyway,
      aiStatus,
      askAi,
      isAiBusy,
      catchUp,
    ]
  );
}

function aiMessage(
  id: string,
  text: string,
  replyToId: unknown,
  deps: Pick<Deps, 'chatMessagesRef'>
): ChatMessage {
  const quoted =
    typeof replyToId === 'string'
      ? deps.chatMessagesRef.current.find((m) => m.id === replyToId)
      : undefined;
  return {
    id,
    userId: AI_USER_ID,
    username: AI_USERNAME,
    message: text,
    timestamp: new Date().toISOString(),
    replyTo: quoted
      ? {
          id: quoted.id,
          userId: quoted.userId,
          username: quoted.username,
          message: quoted.message.slice(0, 120),
        }
      : null,
    mentions: [],
    reactions: {},
    ai: true,
  };
}
