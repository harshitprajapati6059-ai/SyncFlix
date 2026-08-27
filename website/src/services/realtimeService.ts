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
 *
 * A room outlives the tab being looked at. People watch in another tab for the
 * length of an episode, and a room tab that has been hidden for that long is a
 * hostile place for a connection: the browser throttles its timers to about one
 * wake-up a minute, may freeze the page outright, and anything in the middle of
 * the network is free to drop a socket that has gone quiet. So the channel here
 * is supervised rather than merely opened - see "Staying connected" below.
 */

import type { RealtimeChannel as SupabaseRealtimeChannel } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/client';
import { createBackgroundTicker, type BackgroundTicker } from '@/services/backgroundTicker';
import { getRoomJoinedAt, getRoomHostSeq, getRoomHostOnly } from '@/utils/session';
import type { SyncEventType, PresenceUser, UserRole } from '@/types/room';

export type EventHandler = (
  payload: Record<string, unknown>,
  userId: string,
  username: string
) => void;
export type PresenceHandler = (users: PresenceUser[]) => void;
/**
 * `reconnecting` is distinct from `connecting` on purpose: it means the room is
 * still ours and is coming back, so the UI stays where it is rather than being
 * replaced by the first-connect screen. `disconnected` is only ever reached by
 * leaving deliberately.
 */
export type ConnectionStatus =
  'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'error';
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

/** Backoff between rejoin attempts, in ms. The last entry repeats forever. */
const RETRY_DELAYS_MS = [500, 1000, 2000, 5000, 10000];

/** How often the connection is checked for life, foreground or background. */
const WATCHDOG_INTERVAL_MS = 5000;

/**
 * How long a connection may look unhealthy before it is rebuilt from scratch.
 *
 * Long enough that realtime-js's own rejoin - which is quicker than this in the
 * ordinary case of a socket that simply blinked - gets first refusal.
 */
const STALL_TIMEOUT_MS = 12000;

/** The least time between two presence publishes prompted by returning to the tab. */
const WAKE_TRACK_COOLDOWN_MS = 60000;

/**
 * How long mic/camera/screen-share toggles are coalesced before one presence
 * publish carries them all - see updatePresence. Short enough to feel instant,
 * long enough to fold a rapid mute/unmute (or a hotkey held down) into a single
 * re-track instead of a burst of them.
 */
const CALL_FLAG_PUBLISH_MS = 350;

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

  const eventHandlers = new Map<SyncEventType, EventHandler[]>();
  const boundEvents = new Set<SyncEventType>();
  let presenceHandler: PresenceHandler | null = null;
  let statusHandler: StatusHandler | null = null;

  // ─── Supervisor state ─────────────────────────────────────────────────────
  /**
   * The live Supabase channel, replaced wholesale whenever the connection has
   * to be rebuilt. Nothing outside this module ever sees the swap: callers hold
   * the facade returned below, and the handlers they registered are re-bound
   * onto whichever channel is current.
   */
  let channel: SupabaseRealtimeChannel | null = null;
  /** connect() has been called - the supervisor should be holding a channel. */
  let started = false;
  /** disconnect() has been called. Terminal: nothing reconnects after this. */
  let stopped = false;
  /** True once we have been in the room, which is what makes a later loss a *re*connect. */
  let everConnected = false;
  let status: ConnectionStatus = 'connecting';
  let attempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the pending retry is due, so the watchdog can fire it on time. */
  let retryAt = 0;
  /** When the connection was last provably alive - the clock a stall is measured on. */
  let lastHealthyAt = 0;
  /** When coming back to the tab last cost a presence publish - see wake(). */
  let lastWakeTrackAt = 0;
  let watchdog: BackgroundTicker | null = null;

  const setStatus = (next: ConnectionStatus) => {
    if (next === status) return;
    status = next;
    statusHandler?.(next);
  };

  let rev = 0;
  /** Pending coalesced publish of mic/camera/screen flags - see updatePresence. */
  let callFlagPublishTimer: ReturnType<typeof setTimeout> | null = null;
  /** Set once this seat has been handed to another document - see releasePresence. */
  let presenceReleased = false;
  /**
   * True only on the handover path (releasePresence), as opposed to an ordinary
   * disconnect which also sets presenceReleased. Tells disconnect() to leave the
   * shared presence key in place for the successor document rather than
   * untracking it.
   */
  let seatHandedOff = false;
  /**
   * Publish our presence, stamped so receivers can tell it from every stale meta
   * still sitting on our key - including ones written before the last reload.
   * See currentMeta() for why the wall-clock stamp is what does the work.
   */
  const trackSelf = () => {
    if (presenceReleased || !channel) return;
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

  /**
   * Wire the roster listeners onto a freshly built channel.
   *
   * Every listener first checks that the channel it belongs to is still the one
   * we are on. A discarded channel is not silent the moment it is dropped - its
   * unsubscribe is a round-trip, and anything arriving in the meantime would be
   * news about a room we have already stopped listening to, landing in a roster
   * that has just been emptied for the replacement. That is how a ghost user
   * outlives the person who left.
   */
  const bindPresence = (ch: SupabaseRealtimeChannel) => {
    ch.on<PresenceState>('presence', { event: 'join' }, ({ key, newPresences }) => {
      if (channel !== ch) return;
      const arrival = currentMeta(newPresences);
      if (!arrival) return;
      const held = roster.get(key);
      if (!held || newerThan(arrival, held)) roster.set(key, arrival);
    });

    ch.on<PresenceState>('presence', { event: 'leave' }, ({ key, leftPresences }) => {
      if (channel !== ch) return;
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

    // Phoenix fires sync once it has applied a full state or a diff, so a single
    // emit here covers however many joins and leaves that diff carried.
    ch.on('presence', { event: 'sync' }, () => {
      if (channel !== ch) return;
      reclaimSeat();
      emitPresence();
    });
  };

  // ─── Broadcast → sync events ──────────────────────────────────────────────
  // Supabase requires one listener per event name; we bind lazily the first
  // time an event is subscribed to, and again on every channel built after that.
  const bindBroadcast = (ch: SupabaseRealtimeChannel, event: SyncEventType) => {
    ch.on('broadcast', { event }, (message) => {
      if (channel !== ch) return; // see bindPresence: a discarded channel says nothing
      const envelope = message.payload as BroadcastEnvelope;
      const handlers = eventHandlers.get(event) ?? [];
      handlers.forEach((h) =>
        h(envelope?.payload ?? {}, envelope?.senderId ?? '', envelope?.senderName ?? '')
      );
    });
  };

  // ─── Staying connected ────────────────────────────────────────────────────
  const clearRetry = () => {
    if (retryTimer === null) return;
    clearTimeout(retryTimer);
    retryTimer = null;
  };

  /** Drop the current channel without giving up the room. */
  const discardChannel = () => {
    const dying = channel;
    channel = null;
    if (!dying) return;
    void supabase.removeChannel(dying);
  };

  /**
   * Build a channel for this room and join it.
   *
   * Rebuilding rather than re-subscribing is deliberate. realtime-js drops a
   * channel that has closed from the socket's channel list, and nothing rejoins
   * it after that - it is dead for the lifetime of the page, which is why the
   * room only ever came back with a reload. A channel stuck mid-join is no
   * better: its join push has been sent and the library will not send it twice.
   * A brand-new channel has neither problem and costs one join round-trip.
   */
  const openChannel = () => {
    if (stopped) return;
    clearRetry();
    discardChannel();

    // Supabase reuses channels by topic. Anything still registered under ours -
    // a channel from a previous attempt whose removal is still in flight, or one
    // left behind by a StrictMode remount - has to go first, or the handlers
    // below land on an already-subscribed channel and it throws "cannot add
    // callbacks after subscribe()".
    supabase
      .getChannels()
      .filter((c) => c.topic === `realtime:${topic}`)
      .forEach((c) => {
        void supabase.removeChannel(c);
      });

    // A rebuilt channel starts from an empty roster: presence arrives again as
    // a full state, and anything held over from the dead one is a guess about a
    // room we were not listening to.
    roster.clear();
    seatSeen = false;

    // The socket is shared by every channel on the client, and a channel cannot
    // join over a dead one. realtime-js brings it back on its own schedule;
    // this is what makes that happen now rather than eventually.
    if (!supabase.realtime.isConnected()) supabase.realtime.connect();

    const ch = supabase.channel(topic, {
      config: {
        presence: { key: user.userId },
        broadcast: { self: true }, // echo our own events back so local UI stays consistent
      },
    });
    channel = ch;
    lastHealthyAt = Date.now();

    bindPresence(ch);
    boundEvents.forEach((event) => bindBroadcast(ch, event));

    ch.subscribe((state) => {
      // A callback from a channel we have already thrown away says nothing
      // about the one we are on now.
      if (stopped || channel !== ch) return;
      if (state === 'SUBSCRIBED') {
        attempt = 0;
        everConnected = true;
        lastHealthyAt = Date.now();
        trackSelf();
        setStatus('connected');
      } else if (state === 'CHANNEL_ERROR' || state === 'TIMED_OUT' || state === 'CLOSED') {
        scheduleReopen();
      }
    });
  };

  /** Try again later, backing off, for as long as it takes. */
  const scheduleReopen = () => {
    if (stopped || retryTimer !== null) return;
    setStatus(everConnected ? 'reconnecting' : 'connecting');
    const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
    attempt += 1;
    retryAt = Date.now() + delay;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      openChannel();
    }, delay);
  };

  /** Rejoin right now, from the top of the backoff. */
  const reopenNow = () => {
    if (stopped) return;
    attempt = 0;
    setStatus(everConnected ? 'reconnecting' : 'connecting');
    openChannel();
  };

  const isHealthy = () => supabase.realtime.isConnected() && channel?.state === 'joined';

  /**
   * The periodic health check.
   *
   * Status callbacks alone cannot notice a connection that died in a background
   * tab. A socket can be gone with the channel still believing it is joined,
   * and a join push can be left in flight with nothing ever answering it. Both
   * present as silence, which is indistinguishable from an idle room until
   * something asks - so this asks, on a timer a hidden tab cannot throttle
   * away. See backgroundTicker.
   */
  const checkHealth = () => {
    if (stopped || !started) return;

    if (retryTimer !== null) {
      // A rejoin is already queued - but it is queued on a page timer, and a
      // hidden tab can stretch a two-second wait into a minute. This tick is
      // not throttled, so it is what actually makes the attempt on time.
      if (Date.now() >= retryAt) {
        clearRetry();
        openChannel();
      }
      return;
    }

    if (isHealthy()) {
      lastHealthyAt = Date.now();
      setStatus('connected');
      return;
    }

    if (!supabase.realtime.isConnected()) supabase.realtime.connect();
    setStatus(everConnected ? 'reconnecting' : 'connecting');

    // Give the library's own rejoin first refusal - it is quicker than a
    // rebuild when the socket merely blinked. Past this window, whatever it is
    // waiting for is not coming.
    if (Date.now() - lastHealthyAt > STALL_TIMEOUT_MS) openChannel();
  };

  /**
   * Recheck the connection the moment this tab could plausibly have missed
   * something: brought back to the front, resumed after being frozen, or handed
   * a network again.
   *
   * This is the path that matters most in practice. The room tab sits hidden
   * behind the streaming tab for an entire episode, where the browser throttles
   * its timers to a crawl and may freeze the page outright. Whatever the
   * connection did while nobody was looking, coming back to it must not mean
   * reloading the page.
   */
  const wake = () => {
    if (stopped || !started) return;
    if (!isHealthy()) {
      reopenNow();
      return;
    }
    lastHealthyAt = Date.now();
    setStatus('connected');
    // Prove the socket rather than trusting readyState: a connection dropped by
    // something in the middle sits locally open with nothing at the other end,
    // and a push is what discovers it. This also re-asserts our seat after a
    // long absence. Rationed, because every track() appends a meta to our
    // presence key that every other client then carries - see updatePresence -
    // and switching tabs is something people do constantly.
    const now = Date.now();
    if (now - lastWakeTrackAt < WAKE_TRACK_COOLDOWN_MS) return;
    lastWakeTrackAt = now;
    trackSelf();
  };

  const onVisibility = () => {
    if (document.visibilityState === 'visible') wake();
  };

  const addWakeListeners = () => {
    if (typeof window === 'undefined') return;
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('resume', wake); // page lifecycle: back from frozen
    window.addEventListener('online', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('pageshow', wake);
  };

  const removeWakeListeners = () => {
    if (typeof window === 'undefined') return;
    document.removeEventListener('visibilitychange', onVisibility);
    document.removeEventListener('resume', wake);
    window.removeEventListener('online', wake);
    window.removeEventListener('focus', wake);
    window.removeEventListener('pageshow', wake);
  };

  return {
    subscribe(event, handler) {
      if (!eventHandlers.has(event)) eventHandlers.set(event, []);
      eventHandlers.get(event)!.push(handler);
      // Handlers are registered before connect(); anything added after that is
      // bound onto the live channel too, and onto every channel built later.
      if (!boundEvents.has(event)) {
        boundEvents.add(event);
        if (channel) bindBroadcast(channel, event);
      }
    },

    onPresenceChange(handler) {
      presenceHandler = handler;
    },

    onStatusChange(handler) {
      statusHandler = handler;
    },

    connect() {
      if (started || stopped) return;
      started = true;
      setStatus('connecting');
      addWakeListeners();
      watchdog = createBackgroundTicker(WATCHDOG_INTERVAL_MS, checkHealth);
      openChannel();
    },

    broadcast(event, payload) {
      const envelope: BroadcastEnvelope = {
        senderId: user.userId,
        senderName: user.username,
        payload,
      };
      void channel?.send({ type: 'broadcast', event, payload: envelope });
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

      // A re-track is a leave+join diff on every other client, and the roster
      // rebuild around that is delicate - a mistimed one briefly drops the
      // person from the call roster, which the call manager then reads as a
      // departure. Mic and camera toggles are frequent and, unlike joining or
      // leaving the call, nobody is harmed by them landing a fraction of a
      // second late - so they are coalesced into one publish rather than one
      // per press. `inCall` still goes out at once: that one is a real
      // arrival/departure and the grace periods downstream are built around it
      // being prompt.
      if ('inCall' in state) {
        if (callFlagPublishTimer) {
          clearTimeout(callFlagPublishTimer);
          callFlagPublishTimer = null;
        }
        trackSelf();
        return;
      }
      if (callFlagPublishTimer) return;
      callFlagPublishTimer = setTimeout(() => {
        callFlagPublishTimer = null;
        if (!presenceReleased) trackSelf();
      }, CALL_FLAG_PUBLISH_MS);
    },

    releasePresence() {
      presenceReleased = true;
      seatHandedOff = true;
      if (callFlagPublishTimer) {
        clearTimeout(callFlagPublishTimer);
        callFlagPublishTimer = null;
      }
    },

    disconnect() {
      // Nothing may re-publish this key once we are on our way out - the
      // self-reclaim above fires off presence syncs, which keep arriving until
      // the channel is actually gone - and nothing may rebuild the connection
      // either, which is what `stopped` settles for the supervisor.
      presenceReleased = true;
      stopped = true;
      if (callFlagPublishTimer) {
        clearTimeout(callFlagPublishTimer);
        callFlagPublishTimer = null;
      }
      clearRetry();
      removeWakeListeners();
      watchdog?.stop();
      watchdog = null;
      eventHandlers.clear();
      boundEvents.clear();
      presenceHandler = null;
      const notify = statusHandler;
      statusHandler = null;
      const dying = channel;
      channel = null;
      if (dying) {
        // A handover (releasePresence already called) must not untrack: the
        // successor document is taking this exact presence key over, and
        // untracking it here removes it on every other client, which drops the
        // person from the call until the successor's own track lands - the very
        // gap reclaimSeat exists to paper over. Just detach the channel.
        if (seatHandedOff) {
          void supabase.removeChannel(dying);
        } else {
          void dying.untrack().finally(() => {
            void supabase.removeChannel(dying);
          });
        }
      }
      notify?.('disconnected');
    },
  };
}
