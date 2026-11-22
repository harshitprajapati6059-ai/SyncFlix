/**
 * Room service - room creation and join-time validation.
 *
 * There is no database. A room is an ephemeral Supabase Realtime channel that
 * exists only while at least one person is connected to it. Consequently:
 *
 *   - createRoom() does no network I/O - it just mints a unique code. The room
 *     "comes into existence" when the host connects to the channel on the room
 *     page and tracks their presence.
 *
 *   - getRoomByCode() can't SELECT from a table. Instead it briefly joins the
 *     channel and inspects presence: if anyone is already there, the room is
 *     live. If nobody appears within a short window, we treat the code as an
 *     inactive/non-existent room.
 */

import type { Room } from '@/types/room';
import { createClient } from '@/lib/supabase/client';
import { generateRoomCode } from '@/utils/roomCode';

/**
 * How long to wait for presence to appear, once joined, before deciding a room
 * is empty. Presence state is pushed straight after the join, so this mostly
 * covers a host who is mid-reload and about to reappear.
 */
const PRESENCE_PROBE_TIMEOUT_MS = 3000;

/**
 * How long the probe may take to join at all. Separate from the presence window
 * on purpose: running both off one clock meant a slow connection used up the
 * time meant for listening, and a room full of people came back "not found".
 */
const PROBE_CONNECT_TIMEOUT_MS = 8000;

/**
 * Why the realtime server could not be asked about a room.
 *
 * - offline: this device has no network.
 * - unreachable: the network is up but Supabase is not answering - the project
 *   is paused or deleted, or something in between blocks websockets.
 * - rejected: Supabase answered and refused our key.
 * - misconfigured: the build has no Supabase credentials at all.
 */
export type ConnectionProblem = 'offline' | 'unreachable' | 'rejected' | 'misconfigured';

/** Thrown by getRoomByCode when it could not find out, as opposed to finding nobody. */
export class RoomLookupError extends Error {
  constructor(readonly problem: ConnectionProblem) {
    super(`Room lookup failed: ${problem}`);
    this.name = 'RoomLookupError';
  }
}

/** A live room, as seen from outside it. */
export interface RoomProbe extends Room {
  /** Display names of everyone currently in it, for spotting a duplicate. */
  occupantNames: string[];
}

/**
 * Creates a new room by minting a unique code. No I/O - the room becomes real
 * when the host connects to the channel and tracks presence on the room page.
 */
export async function createRoom(hostId: string): Promise<Room> {
  const code = generateRoomCode();
  return {
    id: `room:${code}`,
    code,
    createdAt: new Date().toISOString(),
    hostId,
    status: 'active',
  };
}

/**
 * Validates a room code by probing the channel's presence roster.
 *
 * Resolves to the room if at least one participant is currently connected, or
 * null when the server answered and nobody is there (not found / expired).
 * Rejects with a RoomLookupError when the server could not be reached - that
 * used to resolve null too, so a dead backend told every guest their perfectly
 * good code didn't exist. This is a temporary, read-only channel subscription
 * that is torn down before returning.
 */
export async function getRoomByCode(code: string): Promise<RoomProbe | null> {
  let supabase: ReturnType<typeof createClient>;
  try {
    supabase = createClient();
  } catch {
    throw new RoomLookupError('misconfigured');
  }
  const channel = supabase.channel(`room:${code}`, {
    // No presence key needed - this is a passive probe; we never track ourselves.
    config: { broadcast: { self: false } },
  });

  const outcome = await new Promise<RoomProbe | null | ConnectionProblem>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (result: RoomProbe | null | ConnectionProblem) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      void supabase.removeChannel(channel);
      resolve(result);
    };

    // If presence syncs and shows an existing member (a host or viewer already
    // in the room), the room is live.
    const checkPresence = () => {
      const metas = Object.values(channel.presenceState()).flat() as Record<string, unknown>[];
      if (metas.length === 0) return;
      const occupantNames = Array.from(
        new Set(
          metas
            .map((meta) => (typeof meta.username === 'string' ? meta.username : ''))
            .filter(Boolean)
        )
      );
      finish({
        id: `room:${code}`,
        code,
        createdAt: new Date().toISOString(),
        hostId: 'unknown', // real host id resolves from presence on the room page
        status: 'active',
        occupantNames,
      });
    };

    channel.on('presence', { event: 'sync' }, checkPresence);
    channel.on('presence', { event: 'join' }, checkPresence);

    timer = setTimeout(() => finish('unreachable'), PROBE_CONNECT_TIMEOUT_MS);

    channel.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        // Reached the server: from here on, silence means an empty room.
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(() => finish(null), PRESENCE_PROBE_TIMEOUT_MS);
        // presenceState may already be populated on subscribe; check immediately.
        checkPresence();
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        finish('unreachable');
      }
    });
  });

  if (outcome === null || typeof outcome === 'object') return outcome;
  throw new RoomLookupError(await diagnoseConnection());
}

/**
 * Works out why the realtime server can't be reached, for an error worth
 * reading. A channel failure says only "transport failure" whatever the cause;
 * one plain HTTP request to the project separates the causes that need
 * different advice.
 */
export async function diagnoseConnection(): Promise<ConnectionProblem> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'offline';
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  try {
    createClient(); // throws exactly when the credentials are missing
  } catch {
    return 'misconfigured';
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${url}/auth/v1/health`, {
      headers: { apikey: key ?? '' },
      signal: controller.signal,
      cache: 'no-store',
    });
    clearTimeout(timer);
    if (res.status === 401 || res.status === 403) return 'rejected';
    // Answering normally over HTTP while websockets fail is a network that
    // blocks them (or a realtime-only outage) - unreachable either way.
    return 'unreachable';
  } catch {
    return 'unreachable';
  }
}
