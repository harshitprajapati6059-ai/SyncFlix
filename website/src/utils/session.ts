/**
 * Session identity - anonymous, per-tab identity for a SyncFlix participant.
 *
 * SyncFlix has no accounts and no auth. A participant is just a random userId
 * plus a suggested username, held in sessionStorage for the life of the tab.
 * These are created when a user creates or joins a room and read back when the
 * room page mounts.
 */

import { generateUserId, generateUsername } from '@/utils/username';
import type { UserRole } from '@/types/room';

const USER_ID_KEY = 'syncflix_user_id';
const USERNAME_KEY = 'syncflix_username';
const ROLE_KEY = 'syncflix_role';
const JOINED_AT_PREFIX = 'syncflix_joined_at:';
const HOST_SEQ_PREFIX = 'syncflix_host_seq:';
const HOST_ONLY_PREFIX = 'syncflix_host_only:';
const SEAT_PREFIX = 'syncflix_seat:';

export interface SessionIdentity {
  userId: string;
  username: string;
  role: UserRole;
}

/**
 * Persists identity for the current tab. Called from Create/Join flows.
 */
export function setSessionIdentity(identity: SessionIdentity): void {
  if (typeof sessionStorage === 'undefined') return;
  sessionStorage.setItem(USER_ID_KEY, identity.userId);
  sessionStorage.setItem(USERNAME_KEY, identity.username);
  sessionStorage.setItem(ROLE_KEY, identity.role);
}

/**
 * Reads identity for the current tab. If none exists (e.g. the user navigated
 * straight to a room URL), a fresh anonymous identity is created and stored so
 * the participant still gets a stable id + username for the session.
 *
 * `roleHint` (from the room URL) is used only when no role was stored.
 */
export function getSessionIdentity(roleHint: UserRole = 'viewer'): SessionIdentity {
  if (typeof sessionStorage === 'undefined') {
    // SSR / no storage - return an ephemeral identity; the client will re-read.
    return { userId: generateUserId(), username: generateUsername(), role: roleHint };
  }

  let userId = sessionStorage.getItem(USER_ID_KEY);
  let username = sessionStorage.getItem(USERNAME_KEY);
  const storedRole = sessionStorage.getItem(ROLE_KEY) as UserRole | null;

  if (!userId) {
    userId = generateUserId();
    sessionStorage.setItem(USER_ID_KEY, userId);
  }
  if (!username) {
    username = generateUsername();
    sessionStorage.setItem(USERNAME_KEY, username);
  }

  const role = storedRole ?? roleHint;
  if (!storedRole) sessionStorage.setItem(ROLE_KEY, role);

  return { userId, username, role };
}

// ─── Room entry ──────────────────────────────────────────────────────────────
//
// A room URL is not a ticket in. Opened cold - a pasted link, a bookmark, Back
// after leaving - it used to mint a random name on the spot and join, which put
// a stranger in the roster under a name they never chose, and a code nobody was
// in produced a fresh empty room with the visitor as its host. &role=host in
// the URL was honoured from anywhere, too.
//
// So entry is granted per room, by the screens that actually create or join one
// (both of which validate the code and ask for a name), and recorded here for
// the life of the tab: a reload finds it and walks straight back in, everyone
// else is sent to the join form. The role recorded with it is the only place
// the room page learns it created the room.

/** Record that this tab created (`host`) or joined (`viewer`) a room. */
export function grantRoomEntry(roomCode: string, role: UserRole): void {
  if (typeof sessionStorage === 'undefined') return;
  sessionStorage.setItem(SEAT_PREFIX + roomCode, role);
}

/**
 * How this tab came to be in a room, or null when it never was (or has since
 * left). A tab that was already in the room before entries were recorded has a
 * joinedAt pinned instead, and counts as a viewer: host election runs on
 * presence, not on this.
 */
export function getRoomEntry(roomCode: string): UserRole | null {
  if (typeof sessionStorage === 'undefined') return null;
  const stored = sessionStorage.getItem(SEAT_PREFIX + roomCode);
  if (stored === 'host' || stored === 'viewer') return stored;
  return isFirstRoomJoin(roomCode) ? null : 'viewer';
}

// ─── One seat per document ───────────────────────────────────────────────────
//
// sessionStorage is per tab, but not per *document*: Chrome's "Duplicate tab",
// and any tab opened from this one with an opener, start with a copy of it. Both
// tabs then present the same userId, which is the presence key - so the room
// saw one person where there were two, each tab threw away the other's chat
// and playback events as its own echo, and a duplicated host tab put a second
// heartbeat on the wire under the host's name.
//
// A reload must keep its identity, though - that is what keeps the host role
// across a refresh. The two are told apart by a short-lived claim in
// localStorage (shared by every tab on the origin): a live document refreshes
// its claim on the userId every second and withdraws it on pagehide. A copy of
// a tab finds a fresh claim held by somebody else; a reload finds none, because
// the document it replaces withdrew it on the way out.

const LIVE_CLAIM_PREFIX = 'syncflix_live:';
/**
 * How old a claim may be and still count as held. Several refresh periods, so a
 * busy main thread can't make a live tab look dead, and short enough that a tab
 * which died without a pagehide (a crash) frees its seat within seconds.
 */
const LIVE_CLAIM_STALE_MS = 4000;

/** This document's own mark on the claims it holds. */
const DOCUMENT_TOKEN =
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random()}`;

interface LiveClaim {
  token: string;
  at: number;
}

function readClaim(userId: string): LiveClaim | null {
  try {
    const raw = localStorage.getItem(LIVE_CLAIM_PREFIX + userId);
    if (!raw) return null;
    const claim = JSON.parse(raw) as Partial<LiveClaim>;
    if (typeof claim.token !== 'string' || typeof claim.at !== 'number') return null;
    return { token: claim.token, at: claim.at };
  } catch {
    return null;
  }
}

/** Mark `userId` as held by this document, now. */
export function refreshIdentityClaim(userId: string): void {
  try {
    localStorage.setItem(
      LIVE_CLAIM_PREFIX + userId,
      JSON.stringify({ token: DOCUMENT_TOKEN, at: Date.now() } satisfies LiveClaim)
    );
  } catch {
    // Storage blocked or full: duplicate detection just stays off.
  }
}

/** Withdraw this document's claim on `userId`. Leaves anyone else's alone. */
export function releaseIdentityClaim(userId: string): void {
  try {
    if (readClaim(userId)?.token === DOCUMENT_TOKEN) {
      localStorage.removeItem(LIVE_CLAIM_PREFIX + userId);
    }
  } catch {
    // Nothing to release.
  }
}

/**
 * The identity this document should run as in a room.
 *
 * Normally just this tab's session identity. If another live document already
 * holds it - this tab is a copy of one that is still in the room - a fresh
 * userId is minted under the same display name, and every per-room pin copied
 * over with it is dropped: those belong to the original tab's seat, and an
 * inherited joinedAt or hostSeq would let the copy contest that tab's host role.
 */
export function claimSessionIdentity(roleHint: UserRole = 'viewer'): SessionIdentity {
  const identity = getSessionIdentity(roleHint);
  if (typeof sessionStorage === 'undefined' || typeof localStorage === 'undefined') {
    return identity;
  }

  const claim = readClaim(identity.userId);
  const heldElsewhere =
    claim !== null && claim.token !== DOCUMENT_TOKEN && Date.now() - claim.at < LIVE_CLAIM_STALE_MS;
  if (!heldElsewhere) {
    refreshIdentityClaim(identity.userId);
    return identity;
  }

  const fresh: SessionIdentity = {
    userId: generateUserId(),
    username: identity.username,
    role: 'viewer',
  };
  setSessionIdentity(fresh);
  clearAllRoomSessions();
  refreshIdentityClaim(fresh.userId);
  return fresh;
}

/**
 * This tab's join time for a room, stable across page reloads.
 *
 * Host election sorts the presence roster by joinedAt and picks the earliest
 * member, so a timestamp minted on every mount handed the room to whoever
 * hadn't refreshed most recently. Pinning it per room keeps the creator first
 * in the roster no matter how often they reload.
 *
 * Scoped per room code so re-entering a *different* room joins as a newcomer,
 * and cleared on an explicit leave (see clearRoomJoinedAt).
 */
export function getRoomJoinedAt(roomCode: string): string {
  if (typeof sessionStorage === 'undefined') return new Date().toISOString();

  const key = JOINED_AT_PREFIX + roomCode;
  const stored = sessionStorage.getItem(key);
  if (stored) return stored;

  const joinedAt = new Date().toISOString();
  sessionStorage.setItem(key, joinedAt);
  return joinedAt;
}

/**
 * True when this tab has no joinedAt pinned for the room yet - i.e. the next
 * getRoomJoinedAt() mints one, and this is a first arrival rather than a reload.
 */
export function isFirstRoomJoin(roomCode: string): boolean {
  if (typeof sessionStorage === 'undefined') return true;
  return sessionStorage.getItem(JOINED_AT_PREFIX + roomCode) === null;
}

/** Replace this tab's pinned joinedAt for a room. See realtimeService's skew guard. */
export function setRoomJoinedAt(roomCode: string, joinedAt: string): void {
  if (typeof sessionStorage === 'undefined') return;
  sessionStorage.setItem(JOINED_AT_PREFIX + roomCode, joinedAt);
}

/**
 * This tab's host-transfer counter for a room - 0 when the role was never
 * handed to us. Published into presence; the highest counter in the room is
 * host. Persisted for the same reason as joinedAt: a host who was *given* the
 * role must keep it across a reload.
 */
export function getRoomHostSeq(roomCode: string): number {
  if (typeof sessionStorage === 'undefined') return 0;
  const stored = Number(sessionStorage.getItem(HOST_SEQ_PREFIX + roomCode));
  return Number.isFinite(stored) && stored > 0 ? stored : 0;
}

export function setRoomHostSeq(roomCode: string, seq: number): void {
  if (typeof sessionStorage === 'undefined') return;
  sessionStorage.setItem(HOST_SEQ_PREFIX + roomCode, String(seq));
}

/**
 * The host-only playback lock this tab publishes while it holds the host role.
 * Off unless explicitly turned on, and remembered across a reload so refreshing
 * doesn't quietly unlock the room.
 */
export function getRoomHostOnly(roomCode: string): boolean {
  if (typeof sessionStorage === 'undefined') return false;
  return sessionStorage.getItem(HOST_ONLY_PREFIX + roomCode) === 'true';
}

export function setRoomHostOnly(roomCode: string, hostOnly: boolean): void {
  if (typeof sessionStorage === 'undefined') return;
  sessionStorage.setItem(HOST_ONLY_PREFIX + roomCode, String(hostOnly));
}

/**
 * Forgets everything pinned to a room. Called when the user deliberately
 * leaves, so walking back in later puts them at the end of the roster instead
 * of letting them reclaim the host role from whoever inherited it - and, with
 * the entry gone, walking back in means the join form again rather than Back
 * quietly re-entering the room.
 */
export function clearRoomSession(roomCode: string): void {
  if (typeof sessionStorage === 'undefined') return;
  sessionStorage.removeItem(JOINED_AT_PREFIX + roomCode);
  sessionStorage.removeItem(HOST_SEQ_PREFIX + roomCode);
  sessionStorage.removeItem(HOST_ONLY_PREFIX + roomCode);
  sessionStorage.removeItem(SEAT_PREFIX + roomCode);
}

/** clearRoomSession for every room this tab has pins for. */
function clearAllRoomSessions(): void {
  const prefixes = [JOINED_AT_PREFIX, HOST_SEQ_PREFIX, HOST_ONLY_PREFIX];
  const doomed: string[] = [];
  for (let i = 0; i < sessionStorage.length; i++) {
    const key = sessionStorage.key(i);
    if (key && prefixes.some((prefix) => key.startsWith(prefix))) doomed.push(key);
  }
  doomed.forEach((key) => sessionStorage.removeItem(key));
}
