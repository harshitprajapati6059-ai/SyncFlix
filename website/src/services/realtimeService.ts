/**
 * Realtime service - Supabase Realtime channel management.
 *
 * Rooms are ephemeral: they exist only while users are connected. There is no
 * database. A "room" is simply a Supabase Realtime channel named after the room
 * code, carrying two things:
 *   - Presence  → who is in the room (the connected-user list)
 *   - Broadcast → sync events (PLAY / PAUSE / SEEK / POSITION_UPDATE / …) and chat
 *
 * When the last client leaves the channel, the room ceases to exist.
 */

import type { RealtimeChannel as SupabaseRealtimeChannel } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/client';
import { getRoomJoinedAt, getRoomHostSeq, getRoomHostOnly } from '@/utils/session';
import type { SyncEventType, PresenceUser, UserRole } from '@/types/room';

export type EventHandler = (
  payload: Record<string, unknown>,
  userId: string,
  username: string
) => void;
export type PresenceHandler = (users: PresenceUser[]) => void;
export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'error';
export type StatusHandler = (status: ConnectionStatus) => void;

export interface RealtimeChannel {
  /** Register a handler for an incoming broadcast event. Call before connect(). */
  subscribe: (event: SyncEventType, handler: EventHandler) => void;
  /** Register a handler that fires whenever the presence roster changes. */
  onPresenceChange: (handler: PresenceHandler) => void;
  /** Register a handler for connection-status transitions. */
  onStatusChange: (handler: StatusHandler) => void;
  /** Open the channel. Tracks our presence and starts receiving events. */
  connect: () => void;
  /** Send a broadcast event to everyone in the room (including ourselves). */
  broadcast: (event: SyncEventType, payload: Record<string, unknown>) => void;
  /** Update our own presence metadata (merged into the tracked state). */
  updatePresence: (state: Partial<PresenceUser>) => void;
  /**
   * Hand this seat to another document and stop writing to it, permanently.
   *
   * The docked sidebar runs under the *same* userId as the room tab that opened
   * it - deliberately, so one person occupies one seat - which makes the
   * presence key something two documents briefly share. Whichever of them
   * writes last wins on every other client, so the one standing down must stop
   * writing the moment it knows it has been replaced. Without this, the room
   * tab's teardown published `inCall: false` over a sidebar that was by then
   * on the call, and the untrack that followed removed the key outright:
   * everyone else saw the person leave the call at the exact moment they
   * joined it, and nothing ever put them back.
   */
  releasePresence: () => void;
  /** Leave the room and tear down the channel. */
  disconnect: () => void;
}

/** Identity carried by a channel member. */
export interface ChannelUser {
  userId: string;
  username: string;
  role: UserRole;
}

/** The shape we track into Supabase presence. */
interface PresenceState {
  userId: string;
  username: string;
  role: UserRole;
  joinedAt: string;
  /** Bumped on every track() so the newest meta for a key is identifiable. */
  rev: number;
  /**
   * Wall-clock stamp of this track(), and the primary way the newest meta is
   * found. `rev` alone can't do it: it restarts at 1 on every page load while
   * the metas it competes with survive, so after a reload the pre-reload meta
   * outranked the live one forever.
   *
   * Only ever compared against other metas for the *same* key - i.e. stamps
   * produced by one machine's clock - so cross-device clock skew never matters.
   */
  at: number;
  hostSeq: number;
  hostOnly: boolean;
  inCall?: boolean;
  cameraOn?: boolean;
  micOn?: boolean;
  screenSharing?: boolean;
  // Needed so this can be handed to channel.track() as a payload. It also means
  // a field can be *written* into presence that the projection below never
  // reads back out, with nothing to catch it - see CALL_FLAG_KEYS.
  [key: string]: unknown;
}

/**
 * How long a seat that vanished from the roster is left alone before we
 * re-publish it, so a burst of presence syncs can't become a burst of track()s.
 */
const RECLAIM_COOLDOWN_MS = 2000;

/** The volatile call flags a participant publishes about themselves. */
type CallFlags = Pick<PresenceUser, 'inCall' | 'cameraOn' | 'micOn' | 'screenSharing'>;

/**
 * Every call flag, as an exhaustive lookup rather than a list.
 *
 * The mapped type is the point: `Required` forces this object to name every key
 * in CallFlags, so adding a flag there without adding it here fails to compile.
 * That is what stops the projection from silently dropping a field - which is
 * precisely how `screenSharing` came to be published by the sharer and never
 * seen by anyone else, leaving a shared screen invisible to the whole room.
 */
const CALL_FLAG_KEYS: { [K in keyof Required<CallFlags>]: true } = {
  inCall: true,
  cameraOn: true,
  micOn: true,
  screenSharing: true,
};

function callFlagsOf(meta: PresenceState): CallFlags {
  const flags: CallFlags = {};
  (Object.keys(CALL_FLAG_KEYS) as (keyof CallFlags)[]).forEach((key) => {
    flags[key] = meta[key] as boolean | undefined;
  });
  return flags;
}

/**
 * Orders two metas for the same presence key by how recently they were tracked.
 *
 * `at` (wall-clock at track() time) does the work. An incrementing `rev` can't:
 * it restarts at 1 on every page load while the metas it competes with survive,
 * so after a refresh the pre-refresh meta won forever and the viewer stayed
 * frozen on old state until they themselves reloaded. `rev` only breaks ties
 * inside a single millisecond.
 *
 * Only ever compares metas carrying one user's key - i.e. stamps from a single
 * machine's clock - so cross-device clock skew never enters into it.
 */
function newerThan(a: PresenceState, b: PresenceState): boolean {
  const [aAt, aRev] = [a.at ?? 0, a.rev ?? 0];
  const [bAt, bRev] = [b.at ?? 0, b.rev ?? 0];
  return aAt !== bAt ? aAt > bAt : aRev > bRev;
}

/**
 * The current meta out of a set for one presence key.
 *
 * A payload routinely carries more than one: re-tracking - how a call-state
 * change or a host handover is published - is delivered as the new meta joining
 * alongside the superseded one leaving.
 */
function currentMeta(entries: PresenceState[] | undefined): PresenceState | undefined {
  if (!entries?.length) return undefined;
  return entries.reduce((newest, entry) => (newerThan(entry, newest) ? entry : newest));
}

/** Every broadcast payload carries the sender's identity so the UI can attribute it. */
interface BroadcastEnvelope {
  senderId: string;
  senderName: string;
  payload: Record<string, unknown>;
}

/**
 * Creates a live realtime channel for a given room code.
 *
 * The channel uses a presence key of the userId, so each user appears exactly
 * once in presence state (a reconnect replaces the entry rather than adding one).
 */
export function createRealtimeChannel(roomCode: string, user: ChannelUser): RealtimeChannel {
  const supabase = createClient();
  // Sticky across reloads - host election reads this, and a fresh timestamp on
  // every mount meant refreshing the page cost you the host role.
  const joinedAt = getRoomJoinedAt(roomCode);
  const topic = `room:${roomCode}`;

  // Supabase reuses channels by topic. If a channel with this topic already
  // exists (e.g. React StrictMode remounted the effect before the previous
  // channel finished tearing down), remove it first so we get a pristine
  // channel. Registering `.on()` handlers on an already-subscribed channel
  // throws "cannot add callbacks after subscribe()".
  supabase
    .getChannels()
    .filter((c) => c.topic === `realtime:${topic}`)
    .forEach((c) => {
      void supabase.removeChannel(c);
    });

  const channel: SupabaseRealtimeChannel = supabase.channel(topic, {
    config: {
      presence: { key: user.userId },
      broadcast: { self: true }, // echo our own events back so local UI stays consistent
    },
  });

  const eventHandlers = new Map<SyncEventType, EventHandler[]>();
  const boundEvents = new Set<SyncEventType>();
  let presenceHandler: PresenceHandler | null = null;
  let statusHandler: StatusHandler | null = null;
  let connected = false;

  let rev = 0;
  /** Set once this seat has been handed to another document - see releasePresence. */
  let presenceReleased = false;
  /**
   * Publish our presence, stamped so receivers can tell it from every stale meta
   * still sitting on our key - including ones written before the last reload.
   * See currentMeta() for why the wall-clock stamp is what does the work.
   */
  const trackSelf = () => {
    if (presenceReleased) return;
    selfPresence.rev = ++rev;
    selfPresence.at = Date.now();
    void channel.track(selfPresence);
  };

  const selfPresence: PresenceState = {
    userId: user.userId,
    username: user.username,
    role: user.role,
    joinedAt,
    rev: 0,
    at: 0, // replaced by trackSelf() before this is ever published
    // Both survive a reload for the same reason joinedAt does - a host who was
    // handed the role, and the lock they set, must come back as they left.
    hostSeq: getRoomHostSeq(roomCode),
    hostOnly: getRoomHostOnly(roomCode),
  };

  // ─── Presence → connected-user list ──────────────────────────────────────
  /**
   * Who is in the room, keyed by presence key, built from join/leave events.
   *
   * `channel.presenceState()` cannot be used for this, because it never lets
   * anyone go. realtime-js's presence adapter renames `phx_ref` →
   * `presence_ref` *in place* on the live state every time it hands metas to a
   * join or leave listener, while the Phoenix code underneath removes departing
   * metas by matching that same `phx_ref`. So the first event a key ever emits
   * strips the one field every later removal needs, and from then on nothing
   * can be evicted from that key: someone who closed the tab stayed in the
   * roster - still listed, still holding a call tile - until the channel was
   * re-subscribed, which only a page reload did.
   *
   * The event payloads themselves are intact, so the roster is assembled from
   * those and the library's own state is never read.
   */
  const roster = new Map<string, PresenceState>();

  const emitPresence = () => {
    if (!presenceHandler) return;
    const now = new Date().toISOString();
    const users: PresenceUser[] = Array.from(roster.values())
      .map((p) => ({
        userId: p.userId,
        username: p.username,
        role: p.role,
        connected: true,
        joinedAt: p.joinedAt,
        lastSeen: now,
        hostSeq: typeof p.hostSeq === 'number' ? p.hostSeq : 0,
        hostOnly: p.hostOnly === true,
        ...callFlagsOf(p),
      }))
      // joinedAt first; userId tiebreak so every client derives the same order
      // (host election picks the first entry - it must be deterministic).
      .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt) || a.userId.localeCompare(b.userId));
    presenceHandler(users);
  };

  channel.on<PresenceState>('presence', { event: 'join' }, ({ key, newPresences }) => {
    const arrival = currentMeta(newPresences);
    if (!arrival) return;
    const held = roster.get(key);
    if (!held || newerThan(arrival, held)) roster.set(key, arrival);
  });

  channel.on<PresenceState>('presence', { event: 'leave' }, ({ key, leftPresences }) => {
    const held = roster.get(key);
    if (!held) return;
    const departed = currentMeta(leftPresences);
    if (!departed) return;
    // A leave carrying something older than what we hold is a superseded meta
    // being cleaned up after a re-track - Phoenix publishes those as a leave and
    // a join in one diff, joins applied first - so the user is still here. Same
    // for someone who reloaded: their dead socket's leave can land after their
    // new one's join, and dropping them on it would empty a seat now occupied.
    if (newerThan(held, departed)) return;
    roster.delete(key);
  });

  /** True once the room has listed us at least once, so a later absence is a loss. */
  let seatSeen = false;
  let lastReclaimAt = 0;

  /**
   * Re-publish ourselves if the room has stopped listing us.
   *
   * A presence key can be dropped by events that have nothing to do with us
   * leaving. The one that bites is the sidebar handover: two documents share
   * one key across it, and the departing one's untrack removes the key on every
   * other client whenever the newest meta they hold happens to be the departing
   * one's. Since presence is only ever published on a *change*, the surviving
   * document had nothing left to say and the seat stayed empty for good - the
   * person was in the call, and to everybody else was not there at all.
   *
   * Re-asserting on absence closes that for any cause, not just this one.
   */
  const reclaimSeat = () => {
    if (presenceReleased || rev === 0) return;
    if (roster.has(user.userId)) {
      seatSeen = true;
      return;
    }
    if (!seatSeen) return; // never listed yet - our first track is still in flight
    const now = Date.now();
    if (now - lastReclaimAt < RECLAIM_COOLDOWN_MS) return;
    lastReclaimAt = now;
    trackSelf();
  };

  // Phoenix fires sync once it has applied a full state or a diff, so a single
  // emit here covers however many joins and leaves that diff carried.
  channel.on('presence', { event: 'sync' }, () => {
    reclaimSeat();
    emitPresence();
  });

  // ─── Broadcast → sync events ──────────────────────────────────────────────
  // Supabase requires one listener per event name; we bind lazily the first
  // time an event is subscribed to.
  const bindBroadcast = (event: SyncEventType) => {
    if (boundEvents.has(event)) return;
    boundEvents.add(event);
    channel.on('broadcast', { event }, (message) => {
      const envelope = message.payload as BroadcastEnvelope;
      const handlers = eventHandlers.get(event) ?? [];
      handlers.forEach((h) =>
        h(envelope?.payload ?? {}, envelope?.senderId ?? '', envelope?.senderName ?? '')
      );
    });
  };

  return {
    subscribe(event, handler) {
      if (!eventHandlers.has(event)) eventHandlers.set(event, []);
      eventHandlers.get(event)!.push(handler);
      bindBroadcast(event);
    },

    onPresenceChange(handler) {
      presenceHandler = handler;
    },

    onStatusChange(handler) {
      statusHandler = handler;
    },

    connect() {
      if (connected) return;
      connected = true;
      statusHandler?.('connecting');
      channel.subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          trackSelf();
          statusHandler?.('connected');
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          statusHandler?.('error');
        } else if (status === 'CLOSED') {
          statusHandler?.('disconnected');
        }
      });
    },

    broadcast(event, payload) {
      const envelope: BroadcastEnvelope = {
        senderId: user.userId,
        senderName: user.username,
        payload,
      };
      void channel.send({ type: 'broadcast', event, payload: envelope });
    },

    updatePresence(state) {
      // Nothing more is ours to say once the seat belongs to another document.
      if (presenceReleased) return;
      // Every track() appends a meta to our presence key that is never evicted,
      // so re-publishing state that hasn't changed grows the payload every
      // client receives for no benefit. Only publish real transitions.
      const changed = Object.entries(state).some(([key, value]) => selfPresence[key] !== value);
      if (!changed) return;
      Object.assign(selfPresence, state);
      trackSelf();
    },

    releasePresence() {
      presenceReleased = true;
    },

    disconnect() {
      // Nothing may re-publish this key once we are on our way out - the
      // self-reclaim below fires off presence syncs, which keep arriving until
      // the channel is actually gone.
      presenceReleased = true;
      eventHandlers.clear();
      boundEvents.clear();
      presenceHandler = null;
      const notify = statusHandler;
      statusHandler = null;
      void channel.untrack().finally(() => {
        void supabase.removeChannel(channel);
      });
      notify?.('disconnected');
    },
  };
}
