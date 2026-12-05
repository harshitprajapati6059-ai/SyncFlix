/**
 * File streaming: from the host, and between viewers.
 *
 * The host picks a file; everyone else plays it while it is still arriving.
 * The bytes travel straight between browsers over RTCDataChannels - the
 * peer-to-peer transport browsers offer (SCTP over DTLS over UDP; congestion
 * controlled, encrypted, multiplexed). Nothing is uploaded to SyncFlix and
 * nothing is stored anywhere but the machines involved.
 *
 * How a film plays before it has finished arriving:
 *
 *   - The file is cut into fixed-size pieces. A viewer asks for pieces by byte
 *     range and whoever it asked reads exactly those bytes and sends them.
 *   - The viewer decides the order. It fetches a head start first (see
 *     `readyTarget`), then keeps going front to back - but whatever the <video>
 *     element is actually waiting on always jumps the queue. A seek, or an MP4
 *     whose index sits at the end of the file, therefore costs one round trip
 *     rather than a wait for everything in between.
 *   - Arrived pieces are served to the element through the stream worker (see
 *     services/streamBridge), which makes them look like an ordinary seekable
 *     URL. The element neither knows nor cares that the file is incomplete.
 *
 * The swarm. With one connection per viewer to the host, five viewers split the
 * host's upload five ways and the host's connection is the ceiling for the
 * whole room. So viewers receiving the same stream also connect to each other
 * (up to MAX_PEERS each) and trade the pieces they hold, the way a torrent
 * does. Every link speaks the same symmetric protocol - either end may ask,
 * either end may answer - so a viewer-to-viewer link is the host's link with
 * a bitfield on each side saying who has what.
 *
 * What goes where:
 *   - Right in front of the playhead, a piece comes from whoever has it and is
 *     quickest - a stalled picture is the one thing worth paying for twice.
 *   - Further ahead, a viewer takes from other viewers what they already have,
 *     and asks the host for pieces nobody near it has yet, each viewer starting
 *     at a different point in that window so they fetch different pieces and
 *     then swap them. The host's upload is spent on new pieces, not on sending
 *     the same piece five times.
 *
 * When the host drops. A viewer keeps every piece it has, keeps trading with
 * the other viewers, and keeps reaching for the host. If the host comes back -
 * a reload, a blip, closing and reopening the player - with the same file, the
 * stream carries on from where it was instead of starting over. A host who
 * left on purpose says so ("away"), which is the difference between "waiting
 * for the host" and "still trying to connect".
 *
 * Signalling rides the room's realtime channel, like the call's does:
 * FILE_SHARE announces what is on offer (and carries the swarm's hellos),
 * FILE_SIGNAL carries the handshake for one connection.
 */

import type { RealtimeChannel } from '@/services/realtimeService';
import { loadIceServers } from '@/services/iceServers';
import { ensureStreamWorker, registerStream, streamUrl } from '@/services/streamBridge';

// ─── Tuning ──────────────────────────────────────────────────────────────────

/** Bytes per piece. Small enough that a seek lands quickly, large enough to keep bookkeeping light. */
export const PIECE_SIZE = 256 * 1024;
/** Payload bytes per data-channel message. Under every browser's message ceiling. */
const FRAME_PAYLOAD = 60 * 1024;
/** Frame header: request id (u32) + offset within the request (u32). */
const FRAME_HEADER = 8;
/** Pieces kept requested from the host at once. Enough to keep the pipe full, few enough to cancel cheaply. */
const HOST_INFLIGHT = 8;
/** Pieces kept requested from one other viewer at once. Their upload is usually the narrower pipe. */
const PEER_INFLIGHT = 6;
/** Senders stop queueing onto a channel above this, and resume below the low mark. */
const SEND_HIGH_WATER = 1024 * 1024;
const SEND_LOW_WATER = 256 * 1024;
/** Buckets in the availability map drawn on the transfer rail. */
export const MAP_BUCKETS = 72;
/** Stats cadence. */
const TICK_MS = 500;
/** A connection attempt that has not opened by now is abandoned and retried. */
const CONNECT_TIMEOUT_MS = 15_000;
/** How long a connection may sit "disconnected" before it is treated as lost. */
const DISCONNECT_GRACE_MS = 5000;
/** A piece the host could not read is not asked of it again for this long. */
const HOST_REFUSAL_BACKOFF_MS = 2000;
/** Consecutive failed attempts before the viewer is told the host cannot be reached. */
const UNREACHABLE_AFTER = 2;
/** Most other viewers one viewer trades with. Each is a connection; past a handful they cost more than they bring. */
const MAX_PEERS = 4;
/** Pieces right in front of the playhead, fetched from whoever is quickest. */
const CRITICAL_PIECES = 6;
/** How far ahead of the playhead the host's pieces are spread between viewers. */
const HOST_WINDOW = 48;
/** A piece asked of another viewer that has not arrived by now is asked of someone else. */
const PEER_REQUEST_TIMEOUT_MS = 8000;
/** The same, for a piece the player is stuck waiting on. */
const URGENT_REQUEST_TIMEOUT_MS = 2500;
/** How often a viewer reminds the room it holds part of a stream. */
const HELLO_EVERY_MS = 12_000;
/** A viewer not heard from for this long is no longer worth dialling. */
const PEER_FORGET_MS = 45_000;
/** Gap between attempts to reach the same viewer. */
const PEER_RETRY_MS = 8000;

const MIB = 1024 * 1024;

/**
 * How much must be in hand before playback starts.
 *
 * About six percent of the file, held between a floor that covers the opening
 * of a small clip and a ceiling that keeps a very large film from asking for
 * minutes of waiting. Starting earlier is possible and looks great for five
 * seconds; this is what makes the first minute survive an uneven connection.
 */
export function readyTarget(size: number): number {
  return Math.min(size, Math.max(3 * MIB, Math.min(size * 0.06, 64 * MIB)));
}

// ─── Public shapes ───────────────────────────────────────────────────────────

/** What a host is offering the room. */
export interface StreamOffer {
  /** Stable for a given file, so a host who re-picks it after a reload resumes the same stream. */
  streamId: string;
  /** userId of the person sending it. */
  from: string;
  fromName: string;
  /** The room video id this file plays under. See `localVideoId`. */
  videoId: string;
  fileName: string;
  title: string;
  size: number;
  mime: string;
  duration: number;
  width: number;
  height: number;
  /**
   * Other copies of the same title the host has loaded, at other resolutions.
   * Each is its own stream a viewer can ask for instead of this one - which is
   * the only honest kind of "quality" there is here: nothing is transcoded, so
   * a lower quality exists exactly when the host has a smaller file of it.
   */
  renditions?: StreamRendition[];
  /**
   * Set on this side only: the sender said they were leaving (closed the tab,
   * left the room). The offer is kept, because they may well be back with it.
   */
  away?: boolean;
}

/** One alternative copy of what is on offer. See StreamOffer.renditions. */
export interface StreamRendition {
  streamId: string;
  fileName: string;
  size: number;
  mime: string;
  duration: number;
  width: number;
  height: number;
}

/** Every stream an offer makes available: the host's own first, then the rest. */
export function offeredStreams(offer: StreamOffer): StreamRendition[] {
  const { streamId, fileName, size, mime, duration, width, height } = offer;
  return [{ streamId, fileName, size, mime, duration, width, height }, ...(offer.renditions ?? [])];
}

export type ReceivePhase =
  /** Reaching the host. */
  | 'connecting'
  /** Collecting the head start. */
  | 'buffering'
  /** Enough is here to play; the rest keeps arriving. */
  | 'ready'
  /** Every byte is here. */
  | 'complete'
  /** This browser cannot play a stream until the page is reloaded. */
  | 'unsupported';

/**
 * Where the host stands, as this viewer sees it.
 *   connected   the line to the host is open
 *   connecting  reaching for it, and not yet worried
 *   away        the host said they left, or several attempts in a row failed:
 *               what is here is kept, and the stream resumes if they return
 */
export type HostLink = 'connected' | 'connecting' | 'away';

export interface IncomingStream {
  offer: StreamOffer;
  phase: ReceivePhase;
  /** URL the <video> element plays from. */
  url: string;
  /** Bytes received so far. */
  have: number;
  /** Contiguous bytes in hand from where playback is (or will start). */
  ahead: number;
  /** Bytes of head start needed before the first play. */
  target: number;
  /** Bytes per second arriving, from everyone, smoothed. */
  rate: number;
  /** The part of `rate` coming from other viewers rather than the host. */
  peerRate: number;
  /** True while the channel to the host is open. */
  connected: boolean;
  /** True once several attempts to reach the host have failed in a row. */
  unreachable: boolean;
  host: HostLink;
  /** Other viewers this one is trading pieces with right now. */
  peers: number;
  /** Bytes that came from other viewers instead of the host. */
  fromPeers: number;
  /** Availability per bucket, one digit 0-9 each. See MAP_BUCKETS. */
  map: string;
}

export interface OutgoingPeer {
  userId: string;
  username: string;
  connected: boolean;
  have: number;
  ready: boolean;
  complete: boolean;
  /** The viewer's player has run dry and is waiting on us. */
  stalled: boolean;
  rate: number;
  map: string;
  /** Bytes this viewer got from other viewers instead of from us. */
  fromPeers: number;
}

export interface OutgoingStream {
  offer: StreamOffer;
  peers: OutgoingPeer[];
  /** Total bytes per second leaving this machine. */
  rate: number;
  /** Set when the file can no longer be read off disk. */
  unreadable: boolean;
}

export interface FileShareSnapshot {
  /** The newest offer from somebody else in the room. */
  offer: StreamOffer | null;
  incoming: IncomingStream | null;
  outgoing: OutgoingStream | null;
}

export interface SeedMeta {
  videoId: string;
  title: string;
  duration: number;
  width: number;
  height: number;
}

export interface SeededFile {
  file: File;
  meta: SeedMeta;
}

export interface FileShareManager {
  /** Bind to a room channel. Call once the channel exists; detach before it goes. */
  attach: (channel: RealtimeChannel, userId: string) => void;
  detach: () => void;
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => FileShareSnapshot;

  // Host
  /**
   * Offer this file to the room. Re-offering the same file is a cheap no-op.
   * `alternates` are other copies of the same title, which viewers may choose
   * to receive instead.
   */
  seed: (file: File, meta: SeedMeta, alternates?: SeededFile[]) => void;
  /** Withdraw the offer for good: the room is moving to something else. */
  stopSeeding: () => void;
  /**
   * The files currently on offer, the host's own first. Lets a player that was
   * closed and reopened pick up the file it was sending without asking for it
   * again - the File handle outlives the component that was holding it.
   */
  seededFiles: () => SeededFile[];

  // Viewer
  /** Ask the room whether anything is on offer. */
  query: () => void;
  /**
   * Start (or resume) receiving the current offer. `startFraction` is roughly
   * where the room is in the file, so a late joiner buffers from there rather
   * than from the opening credits.
   */
  receive: (streamId: string, startFraction?: number) => void;
  /** Pause or resume fetching without discarding what has arrived. */
  setReceiving: (wanted: boolean) => void;
  /** Throw the incoming stream away. */
  dropIncoming: () => void;
  /** The player ran dry / recovered. Relayed to the host's readout. */
  reportStalled: (stalled: boolean) => void;
}

const EMPTY: FileShareSnapshot = { offer: null, incoming: null, outgoing: null };

// ─── Helpers ─────────────────────────────────────────────────────────────────

function fnv(input: string, seed: number): string {
  let h = seed;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** Identity of a file on disk. Same file, same id - across reloads too. */
export function streamIdFor(file: File): string {
  const basis = `${file.name}|${file.size}|${file.lastModified}`;
  return `${fnv(basis, 0x811c9dc5)}${fnv(basis, 0x1b873593)}`;
}

/** A small stable number per person, so viewers spread over different pieces. */
function spreadSeed(userId: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < userId.length; i += 1) {
    h ^= userId.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function newSession(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  ogv: 'video/ogg',
  ogg: 'video/ogg',
  ts: 'video/mp2t',
  m2ts: 'video/mp2t',
  '3gp': 'video/3gpp',
};

function mimeFor(file: File): string {
  if (file.type) return file.type;
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? '';
  return MIME_BY_EXTENSION[ext] ?? 'video/mp4';
}

const EMPTY_MAP = '0'.repeat(MAP_BUCKETS);

/** One bit per piece, as base64. 16k pieces (a 4 GB film) is under 3 KB. */
function packBits(has: (piece: number) => boolean, count: number): string {
  const bytes = new Uint8Array(Math.ceil(count / 8));
  for (let p = 0; p < count; p += 1) if (has(p)) bytes[p >> 3] |= 1 << (p & 7);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function unpackBits(encoded: string, count: number): Uint8Array | null {
  try {
    const binary = atob(encoded);
    const out = new Uint8Array(count);
    for (let p = 0; p < count; p += 1) {
      const byte = binary.charCodeAt(p >> 3);
      if (byte & (1 << (p & 7))) out[p] = 1;
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Collect ICE candidates for a moment and send them together.
 *
 * A connection gathers a dozen or more in a burst, and the room channel is a
 * rate-limited websocket shared with chat and sync. One message per candidate
 * can lose some of them to the limiter - and a lost candidate is, at worst, the
 * only route between two machines.
 */
function candidateBatcher(send: (candidates: RTCIceCandidateInit[]) => void) {
  let pending: RTCIceCandidateInit[] = [];
  let timer: number | null = null;
  return {
    add(candidate: RTCIceCandidateInit) {
      pending.push(candidate);
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        const batch = pending;
        pending = [];
        if (batch.length) send(batch);
      }, 180);
    },
    cancel() {
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
      pending = [];
    },
  };
}

/** The candidates a signal carries, whichever way it carries them. */
function candidatesIn(payload: Record<string, unknown>): RTCIceCandidateInit[] {
  if (Array.isArray(payload.candidates)) return payload.candidates as RTCIceCandidateInit[];
  if (payload.candidate) return [payload.candidate as RTCIceCandidateInit];
  return [];
}

/** The renditions an offer carries, with anything malformed dropped. */
function readRenditions(value: unknown): StreamRendition[] {
  if (!Array.isArray(value)) return [];
  const out: StreamRendition[] = [];
  for (const raw of value.slice(0, 8)) {
    const r = raw as StreamRendition | null;
    if (!r || typeof r.streamId !== 'string' || typeof r.size !== 'number' || r.size <= 0) continue;
    out.push({
      streamId: r.streamId,
      fileName: typeof r.fileName === 'string' ? r.fileName : '',
      size: r.size,
      mime: typeof r.mime === 'string' ? r.mime : 'video/mp4',
      duration: Number(r.duration) || 0,
      width: Number(r.width) || 0,
      height: Number(r.height) || 0,
    });
  }
  return out;
}

function isOffer(value: unknown): value is StreamOffer {
  const o = value as StreamOffer | null;
  return (
    !!o &&
    typeof o.streamId === 'string' &&
    typeof o.videoId === 'string' &&
    typeof o.fileName === 'string' &&
    typeof o.size === 'number' &&
    o.size > 0
  );
}

function smooth(previous: number, delta: number): number {
  const instant = delta / (TICK_MS / 1000);
  const next = previous === 0 ? instant : previous * 0.7 + instant * 0.3;
  return next < 1024 ? 0 : next;
}

// ─── One connection, either way round ────────────────────────────────────────

interface Inflight {
  piece: number;
  buffer: Uint8Array;
  got: number;
  /** When it was asked for. A peer slower than this is asked no longer. */
  at: number;
}

interface SendRequest {
  id: number;
  start: number;
  end: number;
}

/** What a link needs from whoever owns it. */
interface LinkOwner {
  readonly size: number;
  readonly pieceCount: number;
  /** Bytes for a range, or null when this side does not have them. Throws if the source is gone. */
  read: (start: number, end: number) => Promise<Uint8Array | null>;
  onPiece: (link: Link, piece: number, bytes: Uint8Array) => void;
  /** The other side could not send a piece we asked for. */
  onMiss: (link: Link, piece: number) => void;
  onOpen: (link: Link) => void;
  onClosed: (link: Link) => void;
  /** The other side told us more about what it has. */
  onRemoteHave: (link: Link) => void;
  onStat: (link: Link, stat: Record<string, unknown>) => void;
  /** Our own source could not be read. */
  onUnreadable: () => void;
}

/**
 * One data channel to one other browser.
 *
 * Symmetric on purpose: the host answers requests and never asks; a viewer's
 * link to the host only asks; a link between two viewers does both, at once,
 * on the same channel. Frames are always answers to the receiving side's own
 * requests, so the request ids of the two directions never meet.
 */
class Link {
  readonly pc: RTCPeerConnection;
  dc: RTCDataChannel | null = null;
  closed = false;

  /** What the other side holds, one byte per piece. Null means all of it - the host. */
  private remote: Uint8Array | null;
  remoteCount = 0;
  /** Pieces this side refused us. Not asked of them again. */
  readonly avoid = new Set<number>();

  // Asking
  readonly inflight = new Map<number, Inflight>();
  private nextRequestId = 1;
  received = 0;
  private lastReceived = 0;
  recvRate = 0;

  // Answering
  private queue: SendRequest[] = [];
  private current: number | null = null;
  private cancelled = new Set<number>();
  private sending = false;
  sent = 0;
  private lastSent = 0;
  sendRate = 0;

  /**
   * Set when a scan found nothing this side could give us. Cleared whenever
   * that could change (it tells us of new pieces, a request is withdrawn), so
   * the scan is not repeated over the whole file on every arriving piece.
   */
  exhausted = false;

  private pendingCandidates: RTCIceCandidateInit[] = [];
  private connectTimer: number | null = null;
  private disconnectTimer: number | null = null;
  private readonly batch: ReturnType<typeof candidateBatcher>;

  constructor(
    readonly remoteId: string,
    public remoteName: string,
    readonly session: string,
    readonly initiator: boolean,
    remoteHasAll: boolean,
    iceServers: RTCIceServer[],
    private readonly owner: LinkOwner,
    private readonly signal: (body: Record<string, unknown>) => void
  ) {
    this.remote = remoteHasAll ? null : new Uint8Array(owner.pieceCount);
    if (remoteHasAll) this.remoteCount = owner.pieceCount;

    const pc = new RTCPeerConnection({ iceServers });
    this.pc = pc;
    this.batch = candidateBatcher((candidates) => {
      if (!this.closed) this.signal({ candidates });
    });
    pc.onicecandidate = (e) => {
      if (e.candidate) this.batch.add(e.candidate.toJSON());
    };
    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      if (state === 'failed' || state === 'closed') {
        this.fail();
        return;
      }
      // "disconnected" can sit for half a minute before the browser calls it
      // failed - long enough for every piece asked of this side to hold up
      // playback. A few seconds of it is treated as gone; the stream retries.
      if (state === 'disconnected') {
        if (this.disconnectTimer === null) {
          this.disconnectTimer = window.setTimeout(() => {
            this.disconnectTimer = null;
            if (pc.connectionState === 'disconnected') this.fail();
          }, DISCONNECT_GRACE_MS);
        }
      } else if (this.disconnectTimer !== null) {
        window.clearTimeout(this.disconnectTimer);
        this.disconnectTimer = null;
      }
    };
    if (initiator) {
      this.bind(pc.createDataChannel('syncflix-file', { ordered: true }));
    } else {
      pc.ondatachannel = (e) => this.bind(e.channel);
      // The answerer's clock starts at once: a link whose offer never makes
      // sense must not sit in a peer slot forever.
      this.armConnectTimer();
    }
  }

  private armConnectTimer() {
    if (this.connectTimer !== null) window.clearTimeout(this.connectTimer);
    this.connectTimer = window.setTimeout(() => {
      this.connectTimer = null;
      if (!this.open) this.fail();
    }, CONNECT_TIMEOUT_MS);
  }

  /** Time of the last frame received, or of asking with nothing outstanding. */
  lastProgress = Date.now();

  get open(): boolean {
    return !this.closed && this.dc?.readyState === 'open';
  }

  has(piece: number): boolean {
    return this.remote === null || this.remote[piece] === 1;
  }

  get hasAll(): boolean {
    return this.remote === null;
  }

  private bind(dc: RTCDataChannel) {
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = SEND_LOW_WATER;
    this.dc = dc;
    dc.onopen = () => {
      if (this.connectTimer !== null) window.clearTimeout(this.connectTimer);
      this.connectTimer = null;
      this.owner.onOpen(this);
    };
    dc.onclose = () => this.fail();
    dc.onmessage = (m) => {
      if (typeof m.data === 'string') this.onControl(m.data);
      else this.onFrame(m.data as ArrayBuffer);
    };
    if (dc.readyState === 'open') this.owner.onOpen(this);
  }

  /** Initiator only: make the offer and start the clock on it. */
  async start() {
    try {
      const offer = await this.pc.createOffer();
      await this.pc.setLocalDescription(offer);
      if (this.closed) return;
      this.signal({ sdp: this.pc.localDescription?.toJSON() ?? offer });
      this.armConnectTimer();
    } catch (err) {
      console.warn('[SyncFlix] File stream: could not start a connection', err);
      this.fail();
    }
  }

  async onSignal(payload: Record<string, unknown>) {
    const pc = this.pc;
    if (this.closed) return;
    try {
      if (payload.sdp) {
        await pc.setRemoteDescription(payload.sdp as RTCSessionDescriptionInit);
        if (!this.initiator) {
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          this.signal({ sdp: pc.localDescription?.toJSON() ?? answer });
        }
        const queued = this.pendingCandidates;
        this.pendingCandidates = [];
        for (const candidate of queued) await pc.addIceCandidate(candidate).catch(() => {});
      }
      for (const candidate of candidatesIn(payload)) {
        if (pc.remoteDescription) await pc.addIceCandidate(candidate).catch(() => {});
        else this.pendingCandidates.push(candidate);
      }
    } catch (err) {
      console.warn('[SyncFlix] File stream: bad signal', err);
      // A description that cannot be applied leaves a connection that will
      // never open. Let it go now, so the next attempt has a clean slate.
      if (payload.sdp) this.fail();
    }
  }

  send(message: Record<string, unknown>) {
    if (!this.open) return;
    try {
      this.dc?.send(JSON.stringify(message));
    } catch {
      /* closing - the close handler takes it from here */
    }
  }

  // ── Asking ──

  request(piece: number) {
    const id = this.nextRequestId;
    this.nextRequestId += 1;
    const start = piece * PIECE_SIZE;
    const length = Math.min(PIECE_SIZE, this.owner.size - start);
    // An idle link starts its "no progress" clock at the first new ask, not
    // at whenever it last delivered something.
    if (this.inflight.size === 0) this.lastProgress = Date.now();
    this.inflight.set(id, { piece, buffer: new Uint8Array(length), got: 0, at: Date.now() });
    this.send({ t: 'req', id, start, end: start + length });
  }

  isAsking(piece: number): boolean {
    for (const flight of this.inflight.values()) if (flight.piece === piece) return true;
    return false;
  }

  cancel(ids: number[]) {
    if (!ids.length) return;
    for (const id of ids) this.inflight.delete(id);
    this.exhausted = false;
    this.send({ t: 'cancel', ids });
  }

  private onFrame(data: ArrayBuffer) {
    if (data.byteLength <= FRAME_HEADER) return;
    const view = new DataView(data);
    const id = view.getUint32(0);
    const offset = view.getUint32(4);
    const flight = this.inflight.get(id);
    if (!flight) return; // cancelled while it was on the wire
    const payload = new Uint8Array(data, FRAME_HEADER);
    if (offset + payload.length > flight.buffer.length) return;
    flight.buffer.set(payload, offset);
    flight.got += payload.length;
    this.received += payload.length;
    this.lastProgress = Date.now();
    if (flight.got < flight.buffer.length) return;
    this.inflight.delete(id);
    this.owner.onPiece(this, flight.piece, flight.buffer);
  }

  // ── Answering ──

  private onControl(raw: string) {
    let message: Record<string, unknown> | null = null;
    try {
      message = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!message) return;

    switch (message.t) {
      case 'req': {
        const id = Number(message.id);
        const start = Number(message.start);
        const end = Number(message.end);
        // Never trust a range off the wire: it is clamped to the file and to a
        // sane length, so no request can make this tab read gigabytes into memory.
        if (
          !Number.isInteger(id) ||
          !Number.isFinite(start) ||
          !Number.isFinite(end) ||
          start < 0 ||
          end <= start ||
          end > this.owner.size ||
          end - start > PIECE_SIZE * 4 ||
          this.queue.length > 64
        ) {
          return;
        }
        this.queue.push({ id, start, end });
        void this.drain();
        break;
      }
      case 'cancel': {
        if (!Array.isArray(message.ids)) break;
        const ids = new Set(message.ids.map(Number));
        this.queue = this.queue.filter((r) => !ids.has(r.id));
        if (this.current !== null && ids.has(this.current)) this.cancelled.add(this.current);
        break;
      }
      case 'err': {
        const id = Number(message.id);
        const flight = this.inflight.get(id);
        if (!flight) break;
        this.inflight.delete(id);
        this.owner.onMiss(this, flight.piece);
        break;
      }
      case 'bits': {
        if (this.remote === null || typeof message.b !== 'string') break;
        const bits = unpackBits(message.b, this.owner.pieceCount);
        if (!bits) break;
        this.remote = bits;
        let count = 0;
        for (let p = 0; p < bits.length; p += 1) count += bits[p];
        this.remoteCount = count;
        for (const piece of this.avoid) if (bits[piece]) this.avoid.delete(piece);
        this.owner.onRemoteHave(this);
        break;
      }
      case 'have': {
        if (this.remote === null || !Array.isArray(message.p)) break;
        let added = false;
        for (const raw of message.p) {
          const piece = Number(raw);
          if (!Number.isInteger(piece) || piece < 0 || piece >= this.owner.pieceCount) continue;
          if (this.remote[piece]) continue;
          this.remote[piece] = 1;
          this.remoteCount += 1;
          this.avoid.delete(piece);
          added = true;
        }
        if (added) this.owner.onRemoteHave(this);
        break;
      }
      case 'stat':
        this.owner.onStat(this, message);
        break;
      default:
        break;
    }
  }

  private waitForRoom(dc: RTCDataChannel): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        dc.removeEventListener('bufferedamountlow', done);
        window.clearInterval(poll);
        resolve();
      };
      // The event is the fast path; the poll covers a channel that closes, or a
      // browser that does not fire it for a threshold set after the fact.
      const poll = window.setInterval(() => {
        if (dc.readyState !== 'open' || dc.bufferedAmount <= SEND_LOW_WATER) done();
      }, 250);
      dc.addEventListener('bufferedamountlow', done);
    });
  }

  private refuse(dc: RTCDataChannel, id: number) {
    try {
      dc.send(JSON.stringify({ t: 'err', id }));
    } catch {
      /* closing */
    }
  }

  private async drain() {
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.queue.length && !this.closed) {
        const dc = this.dc;
        if (!dc || dc.readyState !== 'open') return;
        const request = this.queue.shift() as SendRequest;
        this.current = request.id;

        let bytes: Uint8Array | null;
        try {
          bytes = await this.owner.read(request.start, request.end);
        } catch {
          // Moved, deleted, or the drive it lives on was unplugged.
          this.owner.onUnreadable();
          bytes = null;
        }
        if (!bytes || this.cancelled.has(request.id)) {
          if (!bytes) this.refuse(dc, request.id);
          this.cancelled.delete(request.id);
          this.current = null;
          continue;
        }

        for (let offset = 0; offset < bytes.length; offset += FRAME_PAYLOAD) {
          if (this.cancelled.has(request.id)) break;
          if (dc.bufferedAmount > SEND_HIGH_WATER) await this.waitForRoom(dc);
          if (dc.readyState !== 'open' || this.closed) return;
          const length = Math.min(FRAME_PAYLOAD, bytes.length - offset);
          const frame = new Uint8Array(FRAME_HEADER + length);
          const view = new DataView(frame.buffer);
          view.setUint32(0, request.id);
          view.setUint32(4, offset);
          frame.set(bytes.subarray(offset, offset + length), FRAME_HEADER);
          dc.send(frame);
          this.sent += length;
        }
        this.cancelled.delete(request.id);
        this.current = null;
      }
    } catch (err) {
      console.warn('[SyncFlix] File stream: send failed', err);
    } finally {
      this.sending = false;
    }
  }

  tick() {
    this.recvRate = smooth(this.recvRate, this.received - this.lastReceived);
    this.lastReceived = this.received;
    this.sendRate = smooth(this.sendRate, this.sent - this.lastSent);
    this.lastSent = this.sent;
  }

  private fail() {
    if (this.closed) return;
    this.close();
    this.owner.onClosed(this);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.queue = [];
    this.batch.cancel();
    if (this.connectTimer !== null) window.clearTimeout(this.connectTimer);
    this.connectTimer = null;
    if (this.disconnectTimer !== null) window.clearTimeout(this.disconnectTimer);
    this.disconnectTimer = null;
    const { pc, dc } = this;
    if (dc) {
      dc.onopen = null;
      dc.onclose = null;
      dc.onmessage = null;
      try {
        dc.close();
      } catch {
        /* already closed */
      }
    }
    pc.onicecandidate = null;
    pc.onconnectionstatechange = null;
    pc.ondatachannel = null;
    try {
      pc.close();
    } catch {
      /* already closed */
    }
  }
}

// ─── Receiving ───────────────────────────────────────────────────────────────

interface Waiter {
  piece: number;
  wake: () => void;
}

interface KnownPeer {
  name: string;
  /** Last hello. */
  seen: number;
  /** Last time we dialled them, or they us. */
  lastTry: number;
}

interface ReceiverIO {
  /** Send a FILE_SIGNAL. */
  signal: (payload: Record<string, unknown>) => void;
  /** Tell the room about our part in the swarm. */
  swarm: (op: 'hello' | 'bye') => void;
  changed: () => void;
}

/** One viewer's copy of one stream, in the making - and its share of the swarm. */
class Receiver implements LinkOwner {
  offer: StreamOffer;
  readonly url: string;
  readonly size: number;
  readonly pieceCount: number;
  private readonly pieces: (Blob | null)[];
  private haveBytes = 0;
  private haveCount = 0;

  /** Piece the head start is measured from, and where fetching begins. */
  private anchor: number;
  /** Piece most recently read by the player. Fetching continues from here. */
  private cursor: number;
  /** Fetched first regardless of position: the ends of the file, where containers keep their indexes. */
  private readonly bootstrap: number[];
  private waiters: Waiter[] = [];

  // The host
  private host: Link | null = null;
  private hostSession = '';
  private connecting = false;
  private connectStartedAt = 0;
  private failures = 0;
  private retryTimer: number | null = null;
  /** The host said they left. Cleared by their next offer. */
  private hostLeft = false;
  /** A fresh attempt was asked for while one was mid-setup. See connectHost. */
  private reconnectPending = false;
  /** Last time an attempt in progress was replaced on the host's return. */
  private lastForcedRetry = 0;

  // Everyone else
  private readonly peers = new Map<string, Link>();
  private readonly known = new Map<string, KnownPeer>();
  private readonly dialing = new Set<string>();
  private readonly earlyCandidates = new Map<string, RTCIceCandidateInit[]>();
  /** Pieces that arrived since the other viewers were last told. */
  private fresh: number[] = [];
  private lastHello = 0;
  private helloTimer: number | null = null;
  private avoidClearedAt = 0;
  private readonly spread: number;

  private wanted = true;
  private closed = false;
  private latchedReady = false;
  private workerOk: boolean | null = null;
  private stalled = false;
  private fromPeers = 0;
  private unregister: () => void;

  constructor(
    offer: StreamOffer,
    startFraction: number,
    private readonly selfId: string,
    private readonly io: ReceiverIO
  ) {
    this.offer = offer;
    this.size = offer.size;
    this.url = streamUrl(offer.streamId, offer.fileName);
    this.pieceCount = Math.ceil(offer.size / PIECE_SIZE);
    this.pieces = new Array<Blob | null>(this.pieceCount).fill(null);
    this.spread = spreadSeed(selfId);
    this.hostLeft = Boolean(offer.away);

    const fraction = Number.isFinite(startFraction)
      ? Math.min(Math.max(startFraction, 0), 0.98)
      : 0;
    this.anchor = Math.min(this.pieceCount - 1, Math.floor((offer.size * fraction) / PIECE_SIZE));
    this.cursor = this.anchor;

    const last = this.pieceCount - 1;
    this.bootstrap = [...new Set([0, 1, last, last - 1].filter((p) => p >= 0 && p <= last))];

    this.unregister = registerStream(offer.streamId, {
      size: offer.size,
      mime: offer.mime,
      read: (position, maxLength, abort) => this.readForPlayer(position, maxLength, abort),
    });

    void ensureStreamWorker().then((ok) => {
      this.workerOk = ok;
      this.io.changed();
    });
    void this.connectHost();
    this.sayHello();
  }

  // ── Bookkeeping ──

  private pieceLength(piece: number): number {
    return piece === this.pieceCount - 1 ? this.size - piece * PIECE_SIZE : PIECE_SIZE;
  }

  get complete(): boolean {
    return this.haveCount === this.pieceCount;
  }

  /** Contiguous bytes in hand starting at `from`. */
  private contiguousFrom(from: number): number {
    let bytes = 0;
    for (let p = from; p < this.pieceCount && this.pieces[p]; p += 1) bytes += this.pieceLength(p);
    return bytes;
  }

  private target(): number {
    const remaining = this.size - this.anchor * PIECE_SIZE;
    return Math.min(remaining, readyTarget(this.size));
  }

  private map(): string {
    let out = '';
    for (let b = 0; b < MAP_BUCKETS; b += 1) {
      const from = Math.floor((b * this.pieceCount) / MAP_BUCKETS);
      const to = Math.max(from + 1, Math.floor(((b + 1) * this.pieceCount) / MAP_BUCKETS));
      let had = 0;
      let total = 0;
      for (let p = from; p < to && p < this.pieceCount; p += 1) {
        total += 1;
        if (this.pieces[p]) had += 1;
      }
      out += total ? String(Math.min(9, Math.floor((had / total) * 9.999))) : '9';
    }
    return out;
  }

  private openPeers(): Link[] {
    const out: Link[] = [];
    for (const link of this.peers.values()) if (link.open) out.push(link);
    return out;
  }

  snapshot(): IncomingStream {
    const ahead = this.contiguousFrom(this.latchedReady ? this.cursor : this.anchor);
    const target = this.target();
    if (!this.latchedReady && (ahead >= target || this.complete)) this.latchedReady = true;
    const hostOpen = this.host?.open === true;
    const openPeers = this.openPeers();

    let phase: ReceivePhase;
    if (this.workerOk === false) phase = 'unsupported';
    else if (this.complete && this.workerOk) phase = 'complete';
    else if (this.latchedReady && this.workerOk) phase = 'ready';
    else if (this.haveCount > 0 || hostOpen || openPeers.length > 0) phase = 'buffering';
    else phase = 'connecting';

    const unreachable = !this.complete && this.failures >= UNREACHABLE_AFTER;
    const peerRate = openPeers.reduce((sum, link) => sum + link.recvRate, 0);

    return {
      offer: this.offer,
      phase,
      url: this.url,
      have: this.haveBytes,
      ahead,
      target,
      rate: (this.host?.recvRate ?? 0) + peerRate,
      peerRate,
      connected: hostOpen,
      unreachable,
      host: hostOpen ? 'connected' : this.hostLeft || unreachable ? 'away' : 'connecting',
      peers: openPeers.length,
      fromPeers: this.fromPeers,
      map: this.complete ? '9'.repeat(MAP_BUCKETS) : this.map(),
    };
  }

  /** Called on the shared clock. */
  tick() {
    const now = Date.now();
    this.host?.tick();
    for (const link of this.peers.values()) link.tick();

    // Tell the other viewers what is new here.
    if (this.fresh.length) {
      const fresh = this.fresh;
      this.fresh = [];
      for (const link of this.peers.values()) {
        if (!link.open) continue;
        // A long list is better sent as the whole map.
        if (fresh.length > 400) link.send({ t: 'bits', b: this.bits() });
        else link.send({ t: 'have', p: fresh });
      }
    }

    this.sendStat();
    this.expireSlowRequests(now);

    if (now - this.lastHello > HELLO_EVERY_MS) this.sayHello();
    this.maintainPeers(now);
    this.pump();
  }

  private bits(): string {
    return packBits((p) => this.pieces[p] !== null, this.pieceCount);
  }

  private sendStat() {
    const host = this.host;
    if (!host?.open) return;
    const snap = this.snapshot();
    host.send({
      t: 'stat',
      have: snap.have,
      ready: snap.phase === 'ready' || snap.phase === 'complete',
      complete: this.complete,
      stalled: this.stalled,
      map: snap.map,
      peers: this.fromPeers,
    });
  }

  setStalled(stalled: boolean) {
    this.stalled = stalled;
  }

  setWanted(wanted: boolean) {
    this.wanted = wanted;
    if (wanted) {
      if (!this.complete && !this.host && !this.connecting) void this.connectHost();
      this.pump();
    }
  }

  // ── Serving the player ──

  private async readForPlayer(
    position: number,
    maxLength: number,
    abort: AbortSignal
  ): Promise<ArrayBuffer> {
    const first = Math.floor(position / PIECE_SIZE);
    this.cursor = first;

    while (!this.pieces[first]) {
      if (this.closed) throw new Error('Stream closed');
      await new Promise<void>((resolve, reject) => {
        const waiter: Waiter = { piece: first, wake: resolve };
        const onAbort = () => {
          this.waiters = this.waiters.filter((w) => w !== waiter);
          reject(new Error('aborted'));
        };
        if (abort.aborted) {
          onAbort();
          return;
        }
        abort.addEventListener('abort', onAbort, { once: true });
        waiter.wake = () => {
          abort.removeEventListener('abort', onAbort);
          resolve();
        };
        this.waiters.push(waiter);
        this.pump();
      });
    }

    const parts: Blob[] = [];
    let total = 0;
    for (let p = first; p < this.pieceCount && total < maxLength; p += 1) {
      const blob = this.pieces[p];
      if (!blob) break;
      const from = p === first ? position - first * PIECE_SIZE : 0;
      const take = Math.min(blob.size - from, maxLength - total);
      if (take <= 0) break;
      parts.push(blob.slice(from, from + take));
      total += take;
    }
    return new Blob(parts).arrayBuffer();
  }

  private wake(piece: number) {
    const ready = this.waiters.filter((w) => w.piece === piece);
    if (!ready.length) return;
    this.waiters = this.waiters.filter((w) => w.piece !== piece);
    for (const waiter of ready) waiter.wake();
  }

  // ── Serving other viewers ──

  async read(start: number, end: number): Promise<Uint8Array | null> {
    const first = Math.floor(start / PIECE_SIZE);
    const last = Math.floor((end - 1) / PIECE_SIZE);
    const parts: Blob[] = [];
    for (let p = first; p <= last; p += 1) {
      const blob = this.pieces[p];
      if (!blob) return null;
      const from = p === first ? start - p * PIECE_SIZE : 0;
      const to = p === last ? end - p * PIECE_SIZE : blob.size;
      parts.push(blob.slice(from, to));
    }
    return new Uint8Array(await new Blob(parts).arrayBuffer());
  }

  // ── Choosing what to fetch, and from whom ──

  /**
   * Pieces asked of anyone right now. Rebuilt at the start of every pump from
   * the links (a few dozen entries at most) and kept current as the pump asks,
   * so "is it already asked for?" is one lookup rather than a walk over every
   * link for every piece of the file.
   */
  private asked = new Set<number>();
  /** Missing pieces nobody has been asked for. Scans stop the moment it is 0. */
  private unasked = 0;
  /** Pieces the host refused (could not read), and when it may be asked again. */
  private readonly hostRefused = new Map<number, number>();

  private rebuildAsked() {
    const asked = new Set<number>();
    for (const flight of this.host?.inflight.values() ?? []) asked.add(flight.piece);
    for (const link of this.peers.values()) {
      for (const flight of link.inflight.values()) asked.add(flight.piece);
    }
    this.asked = asked;
    let unasked = this.pieceCount - this.haveCount;
    for (const piece of asked) if (!this.pieces[piece]) unasked -= 1;
    this.unasked = Math.max(0, unasked);
  }

  private needs(piece: number): boolean {
    return !this.pieces[piece] && !this.asked.has(piece);
  }

  private ask(link: Link, piece: number) {
    link.request(piece);
    if (!this.asked.has(piece)) {
      this.asked.add(piece);
      this.unasked = Math.max(0, this.unasked - 1);
    }
  }

  /** Something may have become fetchable again: every link is worth scanning. */
  private rescan() {
    if (this.host) this.host.exhausted = false;
    for (const link of this.peers.values()) link.exhausted = false;
  }

  private capacity(link: Link): number {
    return (link.hasAll ? HOST_INFLIGHT : PEER_INFLIGHT) - link.inflight.size;
  }

  private anyPeerHas(piece: number, peers: Link[]): boolean {
    for (const link of peers) if (link.has(piece)) return true;
    return false;
  }

  private hostMay(piece: number, now: number): boolean {
    const until = this.hostRefused.get(piece);
    if (until === undefined) return true;
    if (until > now) return false;
    this.hostRefused.delete(piece);
    return true;
  }

  /** Every open link that could send this piece at all, busy or not. */
  private holders(piece: number, host: Link | null, peers: Link[], now: number): Link[] {
    const out: Link[] = [];
    if (host && this.hostMay(piece, now)) out.push(host);
    for (const link of peers) if (link.has(piece) && !link.avoid.has(piece)) out.push(link);
    return out;
  }

  /**
   * Whoever should be asked for a piece needed soon: another viewer that has
   * it and is not busy, otherwise the host. Spending the host's upload only on
   * what nobody nearer has is what the swarm is for.
   */
  private sourceFor(piece: number, host: Link | null, peers: Link[], now: number): Link | null {
    let best: Link | null = null;
    for (const link of peers) {
      if (!link.has(piece) || link.avoid.has(piece) || this.capacity(link) <= 0) continue;
      if (!best || link.inflight.size < best.inflight.size) best = link;
    }
    // A busy peer is a queue; the host may well be the faster way to a piece
    // the player is about to need.
    if (best && best.inflight.size < 2) return best;
    if (host && this.capacity(host) > 0 && this.hostMay(piece, now)) return host;
    return best;
  }

  /**
   * The player is waiting on a piece nobody has asked for, and everyone who
   * could send it is busy - a seek, usually. Read-ahead from wherever it used
   * to be is now in the way, so just enough of it is withdrawn from one
   * holder to ask for this piece: requests not yet started first, then the
   * one with least done. Anything close behind a wait is kept, or two readers
   * at opposite ends of the file would cancel each other's work forever.
   *
   * Nothing is withdrawn for a piece nobody can send (the host is away and no
   * other viewer has it): that would only throw away work, over and over, on
   * every piece that arrives.
   */
  private makeRoomFor(piece: number, host: Link | null, peers: Link[], now: number) {
    const holders = this.holders(piece, host, peers, now);
    if (!holders.length || holders.some((link) => this.capacity(link) > 0)) return;
    const link = holders.includes(host as Link) ? (host as Link) : holders[0];
    const useful = (p: number) =>
      this.waiters.some((w) => p >= w.piece && p < w.piece + CRITICAL_PIECES + 2);
    const idle: number[] = [];
    let least: { id: number; got: number } | null = null;
    for (const [id, flight] of link.inflight) {
      if (useful(flight.piece)) continue;
      if (flight.got === 0) idle.push(id);
      else if (!least || flight.got < least.got) least = { id, got: flight.got };
    }
    const cancel = idle.length ? idle : least ? [least.id] : [];
    if (!cancel.length) return;
    link.cancel(cancel);
    this.rebuildAsked();
    this.rescan();
  }

  private pump() {
    if (this.closed || !this.wanted || this.complete) return;
    const host = this.host?.open ? this.host : null;
    const peers = this.openPeers();
    if (!host && !peers.length) return;
    const now = Date.now();
    this.rebuildAsked();

    // 1. Whatever the player is stuck on, newest wait first.
    for (let i = this.waiters.length - 1; i >= 0; i -= 1) {
      const piece = this.waiters[i].piece;
      if (!this.needs(piece)) continue;
      let source = this.sourceFor(piece, host, peers, now);
      if (!source) {
        this.makeRoomFor(piece, host, peers, now);
        source = this.sourceFor(piece, host, peers, now);
      }
      if (source) this.ask(source, piece);
    }

    // 2. Right in front of the playhead, and the ends of the file.
    const start = this.latchedReady ? this.cursor : this.anchor;
    const critical: number[] = [];
    for (let p = start; p < this.pieceCount && p < start + CRITICAL_PIECES; p += 1) {
      critical.push(p);
    }
    for (const piece of [...critical, ...this.bootstrap]) {
      if (!this.needs(piece)) continue;
      const source = this.sourceFor(piece, host, peers, now);
      if (source) this.ask(source, piece);
    }

    // 3. From each other viewer, whatever they have that we lack: forward from
    // the playhead first, then anywhere.
    for (const link of peers) {
      if (link.remoteCount === 0 || link.exhausted) continue;
      let room = this.capacity(link);
      let step = 0;
      for (; step < this.pieceCount && room > 0 && this.unasked > 0; step += 1) {
        const piece = (this.cursor + step) % this.pieceCount;
        if (!link.has(piece) || link.avoid.has(piece) || !this.needs(piece)) continue;
        this.ask(link, piece);
        room -= 1;
      }
      // Went all the way round with room to spare: nothing here for us until
      // they tell us of more, or something is withdrawn.
      if (room > 0) link.exhausted = true;
    }

    // 4. From the host, what nobody nearer has.
    if (host) this.fillFromHost(host, peers, now);
  }

  private fillFromHost(host: Link, peers: Link[], now: number) {
    let room = this.capacity(host);
    if (room <= 0 || this.unasked === 0) return;
    const take = (piece: number) => {
      this.ask(host, piece);
      room -= 1;
    };
    const fits = (piece: number) => this.needs(piece) && this.hostMay(piece, now);

    if (peers.length) {
      // Spread: among the pieces just ahead that no other viewer holds, start
      // at a point of our own, so the viewers each fetch a different stretch
      // from the host and trade the rest between them.
      const window: number[] = [];
      for (let p = this.cursor; p < this.pieceCount && p < this.cursor + HOST_WINDOW; p += 1) {
        if (fits(p) && !this.anyPeerHas(p, peers)) window.push(p);
      }
      if (window.length) {
        const offset = this.spread % window.length;
        for (let i = 0; i < window.length && room > 0; i += 1) {
          take(window[(offset + i) % window.length]);
        }
      }
      // Then onward, still preferring what nobody nearer has. Remembered when
      // it comes up empty: arriving pieces cannot make it find more.
      if (!host.exhausted) {
        let found = false;
        for (let step = HOST_WINDOW; step < this.pieceCount && room > 0; step += 1) {
          if (this.unasked === 0) break;
          const piece = (this.cursor + step) % this.pieceCount;
          if (fits(piece) && !this.anyPeerHas(piece, peers)) {
            take(piece);
            found = true;
          }
        }
        if (!found && room > 0) host.exhausted = true;
      }
    }

    // Anything at all, forward from the playhead and then back round.
    for (let step = 0; step < this.pieceCount && room > 0 && this.unasked > 0; step += 1) {
      const piece = (this.cursor + step) % this.pieceCount;
      if (fits(piece)) take(piece);
    }
  }

  /**
   * A viewer that has stopped delivering is asked no more for what it owes;
   * someone else is. Measured from its last delivery rather than from each
   * request, so a piece queued behind others on a slow but working link is
   * not held against it. And never for a piece nobody else could send - a
   * slow source beats none.
   */
  private expireSlowRequests(now: number) {
    const host = this.host?.open ? this.host : null;
    const peers = this.openPeers();
    const urgent = new Set(this.waiters.map((w) => w.piece));
    let withdrew = false;
    for (const link of this.peers.values()) {
      if (!link.inflight.size) continue;
      const pressing = [...link.inflight.values()].some((f) => urgent.has(f.piece));
      const limit = pressing ? URGENT_REQUEST_TIMEOUT_MS : PEER_REQUEST_TIMEOUT_MS;
      if (now - link.lastProgress <= limit) continue;
      const expired: number[] = [];
      for (const [id, flight] of link.inflight) {
        const elsewhere = this.holders(flight.piece, host, peers, now).some((l) => l !== link);
        if (!elsewhere) continue;
        expired.push(id);
        link.avoid.add(flight.piece);
      }
      if (expired.length) {
        link.cancel(expired);
        link.lastProgress = now;
        withdrew = true;
      }
    }
    if (withdrew) this.rescan();
  }

  // ── LinkOwner ──

  onPiece(link: Link, piece: number, bytes: Uint8Array) {
    if (this.closed) return;
    if (link !== this.host) this.fromPeers += bytes.length;
    if (!this.pieces[piece]) {
      this.pieces[piece] = new Blob([bytes as BlobPart]);
      this.haveBytes += bytes.length;
      this.haveCount += 1;
      this.fresh.push(piece);
      this.hostRefused.delete(piece);
    }
    this.wake(piece);

    if (this.complete) {
      this.sendStat();
      this.io.changed();
      return;
    }
    // Crossing the head-start line should not wait for the next tick to show.
    if (!this.latchedReady && this.contiguousFrom(this.anchor) >= this.target()) this.io.changed();
    this.pump();
  }

  onMiss(link: Link, piece: number) {
    if (link === this.host) {
      // The host could not read that range. Not asked of them again for a
      // moment - a host whose disk went away would otherwise be asked in a
      // tight loop - while anyone else who has it still may be.
      this.hostRefused.set(piece, Date.now() + HOST_REFUSAL_BACKOFF_MS);
      window.setTimeout(() => this.pump(), HOST_REFUSAL_BACKOFF_MS + 50);
      this.pump();
      return;
    }
    link.avoid.add(piece);
    this.rescan();
    this.pump();
  }

  onOpen(link: Link) {
    if (this.closed) return;
    if (link === this.host) {
      this.failures = 0;
      this.hostLeft = false;
    } else {
      // Everything we have, once; deltas from here on.
      if (this.haveCount > 0) link.send({ t: 'bits', b: this.bits() });
    }
    this.io.changed();
    this.pump();
  }

  onClosed(link: Link) {
    if (this.closed) return;
    if (link === this.host) {
      this.host = null;
      this.rescan();
      this.hostLost();
      return;
    }
    if (this.peers.get(link.remoteId) === link) this.peers.delete(link.remoteId);
    const known = this.known.get(link.remoteId);
    if (known) known.lastTry = Date.now();
    // What was asked of them is up for grabs again.
    this.rescan();
    this.io.changed();
    this.pump();
  }

  onRemoteHave(link: Link) {
    link.exhausted = false;
    this.pump();
  }

  onStat() {
    /* viewers do not report to each other */
  }

  onUnreadable() {
    /* a piece we hold is a Blob in memory; it cannot go away */
  }

  // ── The host ──

  private async connectHost() {
    if (this.closed || this.complete) return;
    if (this.connecting) {
      // An attempt is mid-setup. Whatever asked for a fresh one (a new sender,
      // say) is honoured as soon as it finishes, rather than dropped.
      this.reconnectPending = true;
      return;
    }
    this.connecting = true;
    this.reconnectPending = false;
    this.connectStartedAt = Date.now();
    this.dropHost();
    const session = newSession();
    this.hostSession = session;

    try {
      const ice = await loadIceServers();
      if (this.closed || this.hostSession !== session) return;
      const to = this.offer.from;
      const link = new Link(
        to,
        this.offer.fromName,
        session,
        true,
        true,
        ice.servers,
        this,
        (body) => this.io.signal({ to, streamId: this.offer.streamId, session, ...body })
      );
      this.host = link;
      await link.start();
    } catch (err) {
      console.warn('[SyncFlix] File stream: could not reach the host', err);
      this.hostLost();
    } finally {
      this.connecting = false;
      if (this.reconnectPending && !this.closed) {
        this.reconnectPending = false;
        if (this.wanted && !this.host?.open) void this.connectHost();
      }
    }
  }

  private dropHost() {
    const host = this.host;
    this.host = null;
    host?.close();
  }

  private hostLost() {
    if (this.closed) return;
    this.dropHost();
    if (this.complete) {
      this.io.changed();
      return;
    }
    this.failures += 1;
    this.io.changed();
    if (this.retryTimer !== null) return;
    // A host who said they left is not worth hammering; their next offer is
    // what brings them back (see hostIsBack).
    const delay = this.hostLeft ? 15_000 : Math.min(8000, 1500 * this.failures);
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      if (this.wanted) void this.connectHost();
    }, delay);
  }

  /** Signalling from the host for this stream. */
  onHostSignal(payload: Record<string, unknown>) {
    const host = this.host;
    if (!host || payload.session !== this.hostSession) return;
    void host.onSignal(payload);
  }

  /** The host said they are leaving. What is here stays; the stream waits for them. */
  setHostAway() {
    this.hostLeft = true;
    this.io.changed();
  }

  /** The host (re)announced the stream - a good moment to stop waiting out a backoff. */
  hostIsBack() {
    const wasAway = this.hostLeft;
    const wasFailing = this.failures > 0;
    this.hostLeft = false;
    if (wasAway) this.io.changed();
    if (this.closed || this.complete || this.host?.open || this.connecting) return;
    if (!this.wanted) return;

    // Waiting out a back-off: the host is evidently there now, so go at once.
    if (!this.host) {
      if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
      void this.connectHost();
      return;
    }

    // An attempt is under way. Re-announcements are frequent (every viewer's
    // query triggers one), so they must not keep killing it - a connection
    // through a relay can take several seconds to open. It is only replaced
    // when it was made while the host was known to be gone (to a host that
    // was not listening), and then at most once per connection timeout.
    const now = Date.now();
    const age = now - this.connectStartedAt;
    if (!(wasAway || wasFailing) || age < 2500) return;
    if (now - this.lastForcedRetry < CONNECT_TIMEOUT_MS) return;
    this.lastForcedRetry = now;
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    void this.connectHost();
  }

  /**
   * Someone else is now offering this same stream - the host came back under
   * a new identity, or the room's file is being sent by somebody new. Only
   * taken up when the current host is not reachable: a working line is not
   * swapped for a different one.
   */
  rehost(from: string, fromName: string): boolean {
    if (this.host?.open || from === this.offer.from) return false;
    // A sender still being reached is not abandoned for another on the first
    // announcement - two people offering the same file would otherwise swap
    // back and forth and neither connection would ever open.
    if (!this.hostLeft && this.failures < UNREACHABLE_AFTER) return false;
    this.offer = { ...this.offer, from, fromName, away: false };
    this.hostLeft = false;
    this.failures = 0;
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.dropHost();
    if (this.wanted) void this.connectHost();
    this.io.changed();
    return true;
  }

  // ── The swarm ──

  private sayHello() {
    if (this.closed) return;
    this.lastHello = Date.now();
    this.io.swarm('hello');
  }

  /** Answer a hello soon, once, so the other side learns we exist and can dial us. */
  private helloSoon() {
    if (this.helloTimer !== null || this.closed) return;
    this.helloTimer = window.setTimeout(
      () => {
        this.helloTimer = null;
        if (Date.now() - this.lastHello > 1000) this.sayHello();
      },
      400 + Math.random() * 900
    );
  }

  /** Of each pair, the one with the smaller id dials. Two offers crossing is the glare this avoids. */
  private dialsTo(peerId: string): boolean {
    return this.selfId < peerId;
  }

  onSwarm(op: string, from: string, name: string) {
    if (this.closed || from === this.selfId || from === this.offer.from) return;
    if (op === 'bye') {
      this.known.delete(from);
      const link = this.peers.get(from);
      if (link) {
        this.peers.delete(from);
        link.close();
        this.io.changed();
        this.pump();
      }
      return;
    }
    if (op !== 'hello') return;
    const isNew = !this.known.has(from);
    const entry = this.known.get(from) ?? { name, seen: 0, lastTry: 0 };
    entry.name = name;
    entry.seen = Date.now();
    this.known.set(from, entry);
    if (this.peers.has(from) || this.dialing.has(from)) return;
    if (this.dialsTo(from)) void this.dial(from);
    else if (isNew) this.helloSoon();
  }

  private maintainPeers(now: number) {
    // A viewer passed over for being slow gets another chance now and then:
    // their connection may have recovered, and they may be the only one with
    // the piece.
    if (now - this.avoidClearedAt > 20_000) {
      this.avoidClearedAt = now;
      for (const link of this.peers.values()) link.avoid.clear();
      this.rescan();
    }
    for (const [id, entry] of this.known) {
      if (now - entry.seen > PEER_FORGET_MS) {
        this.known.delete(id);
        continue;
      }
      if (this.peers.has(id) || this.dialing.has(id) || !this.dialsTo(id)) continue;
      if (now - entry.lastTry < PEER_RETRY_MS) continue;
      void this.dial(id);
    }
  }

  private peerSignal(to: string, session: string) {
    return (body: Record<string, unknown>) =>
      this.io.signal({ to, streamId: this.offer.streamId, session, swarm: true, ...body });
  }

  private async dial(peerId: string) {
    if (this.closed || this.peers.size >= MAX_PEERS) return;
    const entry = this.known.get(peerId);
    if (!entry) return;
    entry.lastTry = Date.now();
    this.dialing.add(peerId);
    try {
      const ice = await loadIceServers();
      if (this.closed || this.peers.has(peerId) || this.peers.size >= MAX_PEERS) return;
      const session = newSession();
      const link = new Link(
        peerId,
        entry.name,
        session,
        true,
        false,
        ice.servers,
        this,
        this.peerSignal(peerId, session)
      );
      this.peers.set(peerId, link);
      await link.start();
    } catch (err) {
      console.warn('[SyncFlix] File stream: could not reach another viewer', err);
    } finally {
      this.dialing.delete(peerId);
    }
  }

  /** Signalling from another viewer about this stream. */
  onPeerSignal(from: string, name: string, payload: Record<string, unknown>) {
    if (this.closed || from === this.selfId) return;
    const session = typeof payload.session === 'string' ? payload.session : '';
    if (!session) return;
    const existing = this.peers.get(from);
    const sdp = payload.sdp as RTCSessionDescriptionInit | undefined;

    if (sdp?.type === 'offer') {
      if (existing?.session === session) return;
      if (existing) {
        // Their offer crossed ours. The pair's designated dialler keeps its own.
        if (this.dialsTo(from) && !existing.open) return;
        this.peers.delete(from);
        existing.close();
      }
      if (this.peers.size >= MAX_PEERS) return;
      const entry = this.known.get(from) ?? { name, seen: Date.now(), lastTry: 0 };
      entry.lastTry = Date.now();
      this.known.set(from, entry);
      this.dialing.add(from);
      void loadIceServers()
        .then((ice) => {
          if (this.closed || this.peers.has(from)) return;
          const link = new Link(
            from,
            name,
            session,
            false,
            false,
            ice.servers,
            this,
            this.peerSignal(from, session)
          );
          this.peers.set(from, link);
          const early = this.earlyCandidates.get(`${from}:${session}`) ?? [];
          this.earlyCandidates.delete(`${from}:${session}`);
          void link.onSignal(payload).then(() => {
            if (early.length) void link.onSignal({ candidates: early });
          });
        })
        .catch((err) => {
          console.warn('[SyncFlix] File stream: could not answer another viewer', err);
        })
        .finally(() => this.dialing.delete(from));
      return;
    }

    if (existing && existing.session === session) {
      void existing.onSignal(payload);
      return;
    }
    // Candidates can outrun the offer's own setup (ICE config is fetched
    // first). Held briefly rather than dropped.
    const candidates = candidatesIn(payload);
    if (candidates.length) {
      const key = `${from}:${session}`;
      const list = [...(this.earlyCandidates.get(key) ?? []), ...candidates];
      this.earlyCandidates.set(key, list.slice(-60));
      if (this.earlyCandidates.size > 32) {
        const oldest = this.earlyCandidates.keys().next().value;
        if (oldest !== undefined) this.earlyCandidates.delete(oldest);
      }
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.io.swarm('bye');
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.helloTimer !== null) window.clearTimeout(this.helloTimer);
    this.helloTimer = null;
    this.dropHost();
    for (const link of this.peers.values()) link.close();
    this.peers.clear();
    this.known.clear();
    this.earlyCandidates.clear();
    this.unregister();
    const waiting = this.waiters;
    this.waiters = [];
    for (const waiter of waiting) waiter.wake();
    this.pieces.fill(null);
  }
}

// ─── Sending ─────────────────────────────────────────────────────────────────

interface ViewerStat {
  have: number;
  ready: boolean;
  complete: boolean;
  stalled: boolean;
  map: string;
  fromPeers: number;
}

const NO_STAT: ViewerStat = {
  have: 0,
  ready: false,
  complete: false,
  stalled: false,
  map: EMPTY_MAP,
  fromPeers: 0,
};

/** The host's side of one viewer: a link that only answers, over one file. */
class Seat implements LinkOwner {
  readonly size: number;
  readonly pieceCount: number;
  link: Link | null = null;
  stat: ViewerStat = NO_STAT;

  constructor(
    readonly userId: string,
    public username: string,
    readonly streamId: string,
    private readonly file: File,
    private readonly hooks: {
      changed: () => void;
      gone: (seat: Seat) => void;
      unreadable: () => void;
    }
  ) {
    this.size = file.size;
    this.pieceCount = Math.ceil(file.size / PIECE_SIZE);
  }

  async read(start: number, end: number): Promise<Uint8Array> {
    return new Uint8Array(await this.file.slice(start, end).arrayBuffer());
  }

  onPiece() {
    /* the host never asks */
  }

  onMiss() {
    /* the host never asks */
  }

  onOpen() {
    this.hooks.changed();
  }

  onClosed() {
    this.hooks.gone(this);
  }

  onRemoteHave() {
    /* the host has it all */
  }

  onStat(_link: Link, message: Record<string, unknown>) {
    this.stat = {
      have: Number(message.have) || 0,
      ready: Boolean(message.ready),
      complete: Boolean(message.complete),
      stalled: Boolean(message.stalled),
      map:
        typeof message.map === 'string' && message.map.length === MAP_BUCKETS
          ? message.map
          : this.stat.map,
      fromPeers: Number(message.peers) || 0,
    };
  }

  onUnreadable() {
    this.hooks.unreadable();
  }

  snapshot(): OutgoingPeer {
    return {
      userId: this.userId,
      username: this.username,
      connected: this.link?.open === true,
      have: this.stat.have,
      ready: this.stat.ready,
      complete: this.stat.complete,
      stalled: this.stat.stalled,
      rate: this.link?.sendRate ?? 0,
      map: this.stat.map,
      fromPeers: this.stat.fromPeers,
    };
  }

  close() {
    this.link?.close();
    this.link = null;
  }
}

// ─── Manager ─────────────────────────────────────────────────────────────────

export function createFileShareManager(): FileShareManager {
  let channel: RealtimeChannel | null = null;
  let selfId = '';
  let unsubscribers: (() => void)[] = [];

  const listeners = new Set<() => void>();
  let snapshot: FileShareSnapshot = EMPTY;

  let remoteOffer: StreamOffer | null = null;
  let receiver: Receiver | null = null;

  let seeding: {
    offer: StreamOffer;
    file: File;
    meta: SeedMeta;
    unreadable: boolean;
  } | null = null;
  /** Other copies of the title on offer, by stream id. See StreamOffer.renditions. */
  const alternates = new Map<string, SeededFile>();
  const seats = new Map<string, Seat>();

  let ticker: number | null = null;
  let lastAnnounce = 0;

  const emit = () => {
    const outgoingPeers = seeding ? [...seats.values()].map((s) => s.snapshot()) : [];
    snapshot = {
      offer: remoteOffer,
      incoming: receiver ? receiver.snapshot() : null,
      outgoing: seeding
        ? {
            offer: seeding.offer,
            peers: outgoingPeers,
            rate: outgoingPeers.reduce((sum, p) => sum + p.rate, 0),
            unreadable: seeding.unreadable,
          }
        : null,
    };
    for (const listener of listeners) listener();
  };

  const syncTicker = () => {
    const needed = receiver !== null || seeding !== null;
    if (needed && ticker === null) {
      ticker = window.setInterval(() => {
        receiver?.tick();
        for (const seat of seats.values()) seat.link?.tick();
        emit();
      }, TICK_MS);
    } else if (!needed && ticker !== null) {
      window.clearInterval(ticker);
      ticker = null;
    }
  };

  const announce = (force = false) => {
    if (!seeding || !channel) return;
    const now = Date.now();
    if (!force && now - lastAnnounce < 800) return;
    lastAnnounce = now;
    channel.broadcast('FILE_SHARE', { kind: 'offer', offer: seeding.offer });
  };

  const closeSeats = () => {
    for (const seat of seats.values()) seat.close();
    seats.clear();
  };

  /** Close the viewers of streams that are no longer offered; leave the rest be. */
  const closeSeatsExcept = (keep: Set<string>) => {
    for (const [userId, seat] of [...seats]) {
      if (keep.has(seat.streamId)) continue;
      seat.close();
      seats.delete(userId);
    }
  };

  const dropReceiver = () => {
    if (!receiver) return;
    receiver.close();
    receiver = null;
  };

  /** Said on the way out: the stream is not over, its sender is just gone for now. */
  const sayAway = () => {
    if (seeding && channel) {
      channel.broadcast('FILE_SHARE', { kind: 'away', streamId: seeding.offer.streamId });
    }
  };

  const onPageHide = (event: PageTransitionEvent) => {
    if (event.persisted) return;
    sayAway();
    // The viewers this one traded with learn it from the room rather than
    // from a connection that times out half a minute later.
    if (receiver) dropReceiver();
  };

  // ── Incoming room messages ──

  const onShare = (payload: Record<string, unknown>, senderId: string, senderName: string) => {
    if (senderId === selfId) return;
    const kind = payload.kind;

    if (kind === 'query') {
      announce();
      return;
    }

    if (kind === 'swarm') {
      if (receiver && payload.streamId === receiver.offer.streamId) {
        receiver.onSwarm(String(payload.op), senderId, senderName);
      }
      return;
    }

    if (kind === 'offer' && isOffer(payload.offer)) {
      const offer: StreamOffer = {
        ...payload.offer,
        from: senderId,
        fromName: senderName,
        renditions: readRenditions(payload.offer.renditions),
        away: false,
      };
      if (receiver) {
        const collecting = receiver.offer.streamId;
        const offersIt = offeredStreams(offer).some((s) => s.streamId === collecting);
        if (receiver.offer.from === offer.from) {
          // The host moved to a different file. What we were collecting is of
          // no use to anyone now.
          if (!offersIt) dropReceiver();
          else receiver.hostIsBack();
        } else if (offersIt) {
          // The same file from somebody else: the host back under a new
          // identity, or someone who has it stepping in. Taken up only when
          // the current sender cannot be reached.
          if (!receiver.rehost(offer.from, offer.fromName)) {
            // Staying with the sender we have; their offer remains the one shown.
            return;
          }
        }
      }
      // Re-announcements are frequent and identical; keeping the same object
      // for them is what stops every consumer treating each as a new offer.
      const same = remoteOffer !== null && JSON.stringify(remoteOffer) === JSON.stringify(offer);
      if (!same) {
        remoteOffer = offer;
        syncTicker();
        emit();
      }
      return;
    }

    if (kind === 'away') {
      if (remoteOffer && remoteOffer.from === senderId) {
        remoteOffer = { ...remoteOffer, away: true };
        if (receiver?.offer.from === senderId) receiver.setHostAway();
        emit();
      }
      return;
    }

    if (kind === 'stop') {
      if (remoteOffer && remoteOffer.from === senderId) {
        const streamId = typeof payload.streamId === 'string' ? payload.streamId : null;
        if (streamId && !offeredStreams(remoteOffer).some((s) => s.streamId === streamId)) return;
        remoteOffer = null;
        if (receiver?.offer.from === senderId) dropReceiver();
        syncTicker();
        emit();
      }
    }
  };

  const earlyCandidates = new Map<string, RTCIceCandidateInit[]>();

  const onSignal = (payload: Record<string, unknown>, senderId: string, senderName: string) => {
    if (senderId === selfId || payload.to !== selfId) return;
    const streamId = payload.streamId;
    const session = typeof payload.session === 'string' ? payload.session : '';
    if (typeof streamId !== 'string' || !session) return;

    // From another viewer, about the stream we are both receiving.
    if (payload.swarm === true) {
      if (receiver && receiver.offer.streamId === streamId) {
        receiver.onPeerSignal(senderId, senderName, payload);
      }
      return;
    }

    // From the host, about the stream we are receiving.
    if (receiver && receiver.offer.streamId === streamId && receiver.offer.from === senderId) {
      receiver.onHostSignal(payload);
      return;
    }

    // From a viewer, about the stream we are sending.
    if (!seeding) return;
    const active = seeding;
    const source =
      active.offer.streamId === streamId ? active.file : alternates.get(streamId)?.file;
    if (!source) return;
    const seat = seats.get(senderId);

    if (payload.sdp) {
      // A new offer is always a fresh attempt: the viewer reloaded, or gave up
      // on the previous connection. The old one is not coming back.
      seat?.close();
      seats.delete(senderId);
      void loadIceServers()
        .then((ice) => {
          if (seeding !== active || !channel) return;
          // The copy asked for was withdrawn while the relay list was loading.
          if (active.offer.streamId !== streamId && alternates.get(streamId)?.file !== source)
            return;
          if (seats.get(senderId)?.link?.session === session) return;
          seats.get(senderId)?.close();
          const created = new Seat(senderId, senderName, streamId, source, {
            changed: emit,
            gone: (lost) => {
              if (seats.get(lost.userId) !== lost) return;
              lost.close();
              seats.delete(lost.userId);
              emit();
            },
            unreadable: () => {
              if (seeding === active && !active.unreadable) {
                active.unreadable = true;
                emit();
              }
            },
          });
          created.link = new Link(
            senderId,
            senderName,
            session,
            false,
            false,
            ice.servers,
            created,
            (body) =>
              channel?.broadcast('FILE_SIGNAL', { to: senderId, streamId, session, ...body })
          );
          seats.set(senderId, created);
          const early = earlyCandidates.get(`${senderId}:${session}`) ?? [];
          earlyCandidates.delete(`${senderId}:${session}`);
          void created.link.onSignal(payload).then(() => {
            if (early.length) void created.link?.onSignal({ candidates: early });
          });
          emit();
        })
        .catch((err) => {
          console.warn('[SyncFlix] File stream: could not answer a viewer', err);
        });
      return;
    }

    const candidates = candidatesIn(payload);
    if (candidates.length) {
      if (seat?.link && seat.link.session === session) {
        void seat.link.onSignal(payload);
      } else {
        // Candidates can outrun the offer's own setup (ICE config is fetched
        // first). Held briefly rather than dropped.
        const key = `${senderId}:${session}`;
        const list = [...(earlyCandidates.get(key) ?? []), ...candidates];
        earlyCandidates.set(key, list.slice(-60));
        // Held for offers that may never come; the oldest go first.
        if (earlyCandidates.size > 32) {
          const oldest = earlyCandidates.keys().next().value;
          if (oldest !== undefined) earlyCandidates.delete(oldest);
        }
      }
    }
  };

  return {
    attach(nextChannel, userId) {
      channel = nextChannel;
      selfId = userId;
      unsubscribers = [
        nextChannel.subscribe('FILE_SHARE', onShare),
        nextChannel.subscribe('FILE_SIGNAL', onSignal),
      ];
      window.addEventListener('pagehide', onPageHide);
    },

    detach() {
      // Leaving, not withdrawing: anyone mid-stream keeps what they have and
      // the stream resumes if this sender comes back with the same file.
      sayAway();
      window.removeEventListener('pagehide', onPageHide);
      for (const off of unsubscribers) off();
      unsubscribers = [];
      closeSeats();
      dropReceiver();
      seeding = null;
      alternates.clear();
      remoteOffer = null;
      earlyCandidates.clear();
      channel = null;
      syncTicker();
      emit();
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    getSnapshot: () => snapshot,

    seed(file, meta, others = []) {
      const streamId = streamIdFor(file);
      // The other copies on offer beside this one. Rebuilt on every call: the
      // player hands over the whole current set each time.
      const nextAlternates = new Map<string, SeededFile>();
      const renditions: StreamRendition[] = [];
      for (const other of others) {
        const id = streamIdFor(other.file);
        if (id === streamId || nextAlternates.has(id)) continue;
        nextAlternates.set(id, other);
        renditions.push({
          streamId: id,
          fileName: other.file.name,
          size: other.file.size,
          mime: mimeFor(other.file),
          duration: other.meta.duration,
          width: other.meta.width,
          height: other.meta.height,
        });
      }
      const stillOffered = new Set([streamId, ...nextAlternates.keys()]);
      const offer: StreamOffer = {
        streamId,
        from: selfId,
        fromName: '',
        videoId: meta.videoId,
        fileName: file.name,
        title: meta.title,
        size: file.size,
        mime: mimeFor(file),
        duration: meta.duration,
        width: meta.width,
        height: meta.height,
        renditions,
      };
      const swapAlternates = () => {
        alternates.clear();
        for (const [id, f] of nextAlternates) alternates.set(id, f);
      };
      if (seeding?.offer.streamId === streamId) {
        const before = seeding.offer;
        swapAlternates();
        // Same bytes, possibly a newer handle to them (the file was re-picked)
        // or metadata the player has since corrected.
        seeding.offer = offer;
        seeding.meta = meta;
        if (seeding.file !== file) {
          seeding.file = file;
          seeding.unreadable = false;
          // Open connections are reading through the old handle; viewers
          // reconnect to the new one within a moment of losing them.
          closeSeats();
        } else {
          closeSeatsExcept(stillOffered);
        }
        if (
          before.videoId !== offer.videoId ||
          before.duration !== offer.duration ||
          before.height !== offer.height ||
          JSON.stringify(before.renditions ?? []) !== JSON.stringify(renditions)
        ) {
          announce(true);
        }
        emit();
        return;
      }
      // Changing which copy the host itself watches is not a new film: when the
      // old one is still on offer as an alternate, nobody watching it is
      // disturbed - no stop goes out, and their connections stay up.
      const sameTitle = seeding !== null && stillOffered.has(seeding.offer.streamId);
      if (seeding && channel && !sameTitle) {
        channel.broadcast('FILE_SHARE', { kind: 'stop', streamId: seeding.offer.streamId });
      }
      if (sameTitle) closeSeatsExcept(stillOffered);
      else closeSeats();
      swapAlternates();
      // Sending and receiving are one seat each: a host has no use for the
      // stream it was a viewer of a moment ago.
      dropReceiver();
      seeding = { offer, file, meta, unreadable: false };
      syncTicker();
      announce(true);
      emit();
    },

    stopSeeding() {
      if (!seeding) return;
      channel?.broadcast('FILE_SHARE', { kind: 'stop', streamId: seeding.offer.streamId });
      closeSeats();
      seeding = null;
      alternates.clear();
      syncTicker();
      emit();
    },

    seededFiles() {
      if (!seeding) return [];
      return [{ file: seeding.file, meta: seeding.meta }, ...alternates.values()];
    },

    query() {
      channel?.broadcast('FILE_SHARE', { kind: 'query' });
    },

    receive(streamId, startFraction = 0) {
      if (!remoteOffer || !channel) return;
      const chosen = offeredStreams(remoteOffer).find((s) => s.streamId === streamId);
      if (!chosen) return;
      // The offer as it reads for the copy asked for: same title, same sender,
      // that copy's own size and dimensions.
      const wanted: StreamOffer = { ...remoteOffer, ...chosen, renditions: undefined };
      if (receiver) {
        if (receiver.offer.streamId === streamId) {
          receiver.setWanted(true);
          return;
        }
        dropReceiver();
      }
      const room = channel;
      receiver = new Receiver(wanted, startFraction, selfId, {
        signal: (payload) => room.broadcast('FILE_SIGNAL', payload),
        swarm: (op) => room.broadcast('FILE_SHARE', { kind: 'swarm', op, streamId }),
        changed: emit,
      });
      syncTicker();
      emit();
    },

    setReceiving(wanted) {
      receiver?.setWanted(wanted);
    },

    dropIncoming() {
      if (!receiver) return;
      dropReceiver();
      syncTicker();
      emit();
    },

    reportStalled(stalled) {
      receiver?.setStalled(stalled);
    },
  };
}

// ─── Formatting, shared by the readouts on both sides ───────────────────────

/** "3.4 MB/s", "620 KB/s". Empty when nothing is moving. */
export function formatRate(bytesPerSecond: number): string {
  if (bytesPerSecond <= 0) return '';
  if (bytesPerSecond >= 1_000_000) return `${(bytesPerSecond / 1_000_000).toFixed(1)} MB/s`;
  return `${Math.max(1, Math.round(bytesPerSecond / 1000))} KB/s`;
}

/** "12s", "4 min", "1h 20m". Empty when it cannot be estimated. */
export function formatEta(bytesLeft: number, bytesPerSecond: number): string {
  if (bytesLeft <= 0 || bytesPerSecond <= 0) return '';
  const seconds = Math.ceil(bytesLeft / bytesPerSecond);
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} min`;
  const hours = Math.floor(seconds / 3600);
  return `${hours}h ${Math.round((seconds % 3600) / 60)}m`;
}
