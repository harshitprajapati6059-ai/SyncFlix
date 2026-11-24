/**
 * Host-to-viewer file streaming.
 *
 * The host picks a file; everyone else plays it while it is still arriving.
 * The bytes travel straight from the host's browser to each viewer's over an
 * RTCDataChannel - the peer-to-peer transport browsers offer (SCTP over DTLS
 * over UDP; the same congestion-controlled, encrypted, multiplexed design QUIC
 * has, minus the server QUIC needs in a browser). Nothing is uploaded to
 * SyncFlix and nothing is stored anywhere but the two machines involved.
 *
 * How a film plays before it has finished arriving:
 *
 *   - The file is cut into fixed-size pieces. A viewer asks for pieces by byte
 *     range and the host reads exactly those bytes off disk and sends them.
 *   - The viewer decides the order. It fetches a head start first (see
 *     `readyTarget`), then keeps going front to back - but whatever the <video>
 *     element is actually waiting on always jumps the queue. A seek, or an MP4
 *     whose index sits at the end of the file, therefore costs one round trip
 *     rather than a wait for everything in between.
 *   - Arrived pieces are served to the element through the stream worker (see
 *     services/streamBridge), which makes them look like an ordinary seekable
 *     URL. The element neither knows nor cares that the file is incomplete.
 *
 * Signalling rides the room's realtime channel, like the call's does: FILE_SHARE
 * announces what is on offer, FILE_SIGNAL carries the handshake for one viewer.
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
/** Pieces a viewer keeps requested at once. Enough to keep the pipe full, few enough to cancel cheaply. */
const MAX_INFLIGHT = 8;
/** The host stops queueing onto a channel above this, and resumes below the low mark. */
const SEND_HIGH_WATER = 1024 * 1024;
const SEND_LOW_WATER = 256 * 1024;
/** Buckets in the availability map drawn on the transfer rail. */
export const MAP_BUCKETS = 72;
/** Stats cadence. */
const TICK_MS = 500;
/** A connection attempt that has not opened by now is abandoned and retried. */
const CONNECT_TIMEOUT_MS = 15_000;
/** Consecutive failed attempts before the viewer is told the host cannot be reached. */
const UNREACHABLE_AFTER = 2;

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
  /** Bytes per second, smoothed. */
  rate: number;
  /** True while the channel to the host is open. */
  connected: boolean;
  /** True once several attempts to reach the host have failed in a row. */
  unreachable: boolean;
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

export interface FileShareManager {
  /** Bind to a room channel. Call once the channel exists; detach before it goes. */
  attach: (channel: RealtimeChannel, userId: string) => void;
  detach: () => void;
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => FileShareSnapshot;

  // Host
  /** Offer this file to the room. Re-offering the same file is a cheap no-op. */
  seed: (file: File, meta: SeedMeta) => void;
  stopSeeding: () => void;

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

// ─── Receiving ───────────────────────────────────────────────────────────────

interface Inflight {
  piece: number;
  buffer: Uint8Array;
  got: number;
}

interface Waiter {
  piece: number;
  wake: () => void;
}

/** One viewer's copy of one stream, in the making. */
class Receiver {
  readonly offer: StreamOffer;
  readonly url: string;
  readonly pieceCount: number;
  private readonly pieces: (Blob | null)[];
  private haveBytes = 0;
  private haveCount = 0;

  /** Piece the head start is measured from, and where fetching begins. */
  private anchor: number;
  /** Piece most recently read by the player. Fetching continues from here. */
  private cursor: number;
  /** Fetched first regardless of position: the ends of the file, where containers keep their indexes. */
  private bootstrap: number[];

  private readonly inflight = new Map<number, Inflight>();
  private waiters: Waiter[] = [];
  private nextRequestId = 1;

  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private session = '';
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private connectTimer: number | null = null;
  private retryTimer: number | null = null;
  private failures = 0;
  private connecting = false;
  private connectStartedAt = 0;

  private wanted = true;
  private closed = false;
  private latchedReady = false;
  private workerOk: boolean | null = null;
  private stalled = false;

  private received = 0;
  private lastReceived = 0;
  private rate = 0;
  private unregister: () => void;

  constructor(
    offer: StreamOffer,
    startFraction: number,
    private readonly signal: (payload: Record<string, unknown>) => void,
    private readonly changed: () => void
  ) {
    this.offer = offer;
    this.url = streamUrl(offer.streamId, offer.fileName);
    this.pieceCount = Math.ceil(offer.size / PIECE_SIZE);
    this.pieces = new Array<Blob | null>(this.pieceCount).fill(null);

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
      read: (position, maxLength, abort) => this.read(position, maxLength, abort),
    });

    void ensureStreamWorker().then((ok) => {
      this.workerOk = ok;
      this.changed();
    });
    void this.connect();
  }

  // ── Bookkeeping ──

  private pieceLength(piece: number): number {
    return piece === this.pieceCount - 1 ? this.offer.size - piece * PIECE_SIZE : PIECE_SIZE;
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
    const remaining = this.offer.size - this.anchor * PIECE_SIZE;
    return Math.min(remaining, readyTarget(this.offer.size));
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

  snapshot(): IncomingStream {
    const ahead = this.contiguousFrom(this.latchedReady ? this.cursor : this.anchor);
    const target = this.target();
    if (!this.latchedReady && (ahead >= target || this.complete)) this.latchedReady = true;

    let phase: ReceivePhase;
    if (this.workerOk === false) phase = 'unsupported';
    else if (this.complete && this.workerOk) phase = 'complete';
    else if (this.latchedReady && this.workerOk) phase = 'ready';
    else if (this.haveCount > 0 || this.dc?.readyState === 'open') phase = 'buffering';
    else phase = 'connecting';

    return {
      offer: this.offer,
      phase,
      url: this.url,
      have: this.haveBytes,
      ahead,
      target,
      rate: this.rate,
      connected: this.dc?.readyState === 'open',
      unreachable: !this.complete && this.failures >= UNREACHABLE_AFTER,
      map: this.complete ? '9'.repeat(MAP_BUCKETS) : this.map(),
    };
  }

  /** Called on the shared clock. Returns true when there is something new to show. */
  tick(): boolean {
    const delta = this.received - this.lastReceived;
    this.lastReceived = this.received;
    const instant = delta / (TICK_MS / 1000);
    const next = this.rate === 0 ? instant : this.rate * 0.7 + instant * 0.3;
    this.rate = next < 1024 ? 0 : next;
    this.sendStat();
    return true;
  }

  private sendStat() {
    if (this.dc?.readyState !== 'open') return;
    const snap = this.snapshot();
    try {
      this.dc.send(
        JSON.stringify({
          t: 'stat',
          have: snap.have,
          ready: snap.phase === 'ready' || snap.phase === 'complete',
          complete: this.complete,
          stalled: this.stalled,
          map: snap.map,
        })
      );
    } catch {
      /* channel closing - the next tick will not get this far */
    }
  }

  setStalled(stalled: boolean) {
    this.stalled = stalled;
  }

  setWanted(wanted: boolean) {
    this.wanted = wanted;
    if (wanted) {
      if (!this.complete && !this.pc && !this.connecting) void this.connect();
      this.pump();
    }
  }

  // ── Serving the player ──

  private async read(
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

  // ── Choosing what to fetch ──

  private isRequested(piece: number): boolean {
    for (const flight of this.inflight.values()) if (flight.piece === piece) return true;
    return false;
  }

  private needs(piece: number): boolean {
    return !this.pieces[piece] && !this.isRequested(piece);
  }

  /** The next piece worth asking for, or -1 when nothing is left. */
  private nextWanted(): number {
    // What the player is stuck on, newest wait first.
    for (let i = this.waiters.length - 1; i >= 0; i -= 1) {
      if (this.needs(this.waiters[i].piece)) return this.waiters[i].piece;
    }
    // The opening of whatever we are about to play, then the ends of the file.
    if (this.needs(this.anchor) && !this.latchedReady) return this.anchor;
    for (const piece of this.bootstrap) if (this.needs(piece)) return piece;
    // Forward from where playback is, then back around for what was skipped.
    for (let p = this.cursor; p < this.pieceCount; p += 1) if (this.needs(p)) return p;
    for (let p = 0; p < this.cursor; p += 1) if (this.needs(p)) return p;
    return -1;
  }

  private pump() {
    const dc = this.dc;
    if (!dc || dc.readyState !== 'open' || !this.wanted || this.closed) return;

    // The player is waiting on something nobody has asked for: a seek. Read-
    // ahead from wherever it used to be is now in the way, so it is withdrawn -
    // but anything close behind a wait is kept, or two readers at opposite
    // ends of the file would cancel each other's work forever.
    const starving = this.waiters.some((w) => this.needs(w.piece));
    if (starving && this.inflight.size > 0) {
      const cancel: number[] = [];
      for (const [id, flight] of this.inflight) {
        const useful = this.waiters.some(
          (w) => flight.piece >= w.piece && flight.piece < w.piece + MAX_INFLIGHT
        );
        if (!useful) cancel.push(id);
      }
      if (cancel.length) {
        for (const id of cancel) this.inflight.delete(id);
        this.send({ t: 'cancel', ids: cancel });
      }
    }

    while (this.inflight.size < MAX_INFLIGHT) {
      const piece = this.nextWanted();
      if (piece < 0) break;
      const id = this.nextRequestId;
      this.nextRequestId += 1;
      const length = this.pieceLength(piece);
      this.inflight.set(id, { piece, buffer: new Uint8Array(length), got: 0 });
      this.send({ t: 'req', id, start: piece * PIECE_SIZE, end: piece * PIECE_SIZE + length });
    }
  }

  private send(message: Record<string, unknown>) {
    try {
      this.dc?.send(JSON.stringify(message));
    } catch {
      /* the close handler will reconnect */
    }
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
    if (flight.got < flight.buffer.length) return;

    this.inflight.delete(id);
    if (!this.pieces[flight.piece]) {
      this.pieces[flight.piece] = new Blob([flight.buffer as BlobPart]);
      this.haveBytes += flight.buffer.length;
      this.haveCount += 1;
    }
    this.wake(flight.piece);

    if (this.complete) {
      this.sendStat();
      this.changed();
      return;
    }
    // Crossing the head-start line should not wait for the next tick to show.
    if (!this.latchedReady && this.contiguousFrom(this.anchor) >= this.target()) this.changed();
    this.pump();
  }

  // ── Connection ──

  private async connect() {
    if (this.closed || this.connecting || this.complete) return;
    this.connecting = true;
    this.connectStartedAt = Date.now();
    this.teardownPeer();
    const session = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    this.session = session;

    try {
      const ice = await loadIceServers();
      if (this.closed || this.session !== session) return;

      const pc = new RTCPeerConnection({ iceServers: ice.servers });
      this.pc = pc;
      const dc = pc.createDataChannel('syncflix-file', { ordered: true });
      dc.binaryType = 'arraybuffer';
      this.dc = dc;

      const batch = candidateBatcher((candidates) => {
        if (this.pc === pc) this.signalHost({ candidates });
      });
      pc.onicecandidate = (e) => {
        if (e.candidate) batch.add(e.candidate.toJSON());
      };
      pc.onconnectionstatechange = () => {
        if (this.pc !== pc) return;
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.lost();
      };
      dc.onopen = () => {
        if (this.dc !== dc) return;
        this.failures = 0;
        if (this.connectTimer !== null) window.clearTimeout(this.connectTimer);
        this.connectTimer = null;
        this.changed();
        this.pump();
      };
      dc.onclose = () => {
        if (this.dc === dc) this.lost();
      };
      dc.onmessage = (e) => {
        if (this.dc !== dc) return;
        if (typeof e.data === 'string') {
          this.onControl(e.data);
        } else {
          this.onFrame(e.data as ArrayBuffer);
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (this.closed || this.pc !== pc) return;
      this.signalHost({ sdp: pc.localDescription?.toJSON() ?? offer });

      this.connectTimer = window.setTimeout(() => {
        this.connectTimer = null;
        if (this.pc === pc && dc.readyState !== 'open') this.lost();
      }, CONNECT_TIMEOUT_MS);
    } catch (err) {
      console.warn('[SyncFlix] File stream: could not start a connection', err);
      this.lost();
    } finally {
      this.connecting = false;
    }
  }

  private signalHost(body: Record<string, unknown>) {
    this.signal({
      to: this.offer.from,
      streamId: this.offer.streamId,
      session: this.session,
      ...body,
    });
  }

  private onControl(raw: string) {
    let message: { t?: string; id?: number } | null = null;
    try {
      message = JSON.parse(raw) as { t?: string; id?: number };
    } catch {
      return;
    }
    if (message?.t === 'err' && typeof message.id === 'number') {
      // The host could not read that range. Let go of it; it is asked for
      // again on the next round rather than immediately, in case the host's
      // disk is the thing that went away.
      this.inflight.delete(message.id);
      window.setTimeout(() => this.pump(), 2000);
    }
  }

  /** Signalling from the host for this stream. */
  async onSignal(payload: Record<string, unknown>) {
    const pc = this.pc;
    if (!pc || payload.session !== this.session) return;
    try {
      if (payload.sdp) {
        await pc.setRemoteDescription(payload.sdp as RTCSessionDescriptionInit);
        const queued = this.pendingCandidates;
        this.pendingCandidates = [];
        for (const candidate of queued) await pc.addIceCandidate(candidate).catch(() => {});
      }
      for (const candidate of candidatesIn(payload)) {
        if (pc.remoteDescription) await pc.addIceCandidate(candidate).catch(() => {});
        else this.pendingCandidates.push(candidate);
      }
    } catch (err) {
      console.warn('[SyncFlix] File stream: bad signal from host', err);
    }
  }

  /** The host (re)announced the stream - a good moment to stop waiting out a backoff. */
  hostIsBack() {
    if (this.closed || this.complete || this.dc?.readyState === 'open' || this.connecting) return;
    if (!this.wanted) return;
    // An attempt already under way gets a moment to land; anything older was
    // made to a host that was not listening yet, and is not worth waiting out.
    const age = Date.now() - this.connectStartedAt;
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.pc && age < 2500) {
      // Looked at again once that moment has passed, rather than left to the
      // full connection timeout.
      this.retryTimer = window.setTimeout(() => {
        this.retryTimer = null;
        this.hostIsBack();
      }, 2600 - age);
      return;
    }
    void this.connect();
  }

  private teardownPeer() {
    if (this.connectTimer !== null) window.clearTimeout(this.connectTimer);
    this.connectTimer = null;
    const { pc, dc } = this;
    this.pc = null;
    this.dc = null;
    this.pendingCandidates = [];
    // Whatever was mid-flight died with the channel; it is asked for again.
    this.inflight.clear();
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
    if (pc) {
      pc.onicecandidate = null;
      pc.onconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        /* already closed */
      }
    }
  }

  private lost() {
    if (this.closed) return;
    this.teardownPeer();
    this.rate = 0;
    if (this.complete) {
      this.changed();
      return;
    }
    this.failures += 1;
    this.changed();
    if (this.retryTimer !== null) return;
    const delay = Math.min(8000, 1500 * this.failures);
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      if (this.wanted) void this.connect();
    }, delay);
  }

  close() {
    this.closed = true;
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.teardownPeer();
    this.unregister();
    const waiting = this.waiters;
    this.waiters = [];
    for (const waiter of waiting) waiter.wake();
    this.pieces.fill(null);
  }
}

// ─── Sending ─────────────────────────────────────────────────────────────────

interface SendRequest {
  id: number;
  start: number;
  end: number;
}

/** One viewer, as the host sees them. */
class SeedPeer {
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null = null;
  private queue: SendRequest[] = [];
  private current: number | null = null;
  private cancelled = new Set<number>();
  private sending = false;
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private closed = false;

  sent = 0;
  private lastSent = 0;
  rate = 0;
  have = 0;
  ready = false;
  complete = false;
  stalled = false;
  map = EMPTY_MAP;

  constructor(
    readonly userId: string,
    public username: string,
    readonly session: string,
    iceServers: RTCIceServer[],
    private readonly file: File,
    private readonly signal: (body: Record<string, unknown>) => void,
    private readonly changed: () => void,
    private readonly gone: (peer: SeedPeer) => void,
    private readonly unreadable: () => void
  ) {
    const pc = new RTCPeerConnection({ iceServers });
    this.pc = pc;
    const batch = candidateBatcher((candidates) => {
      if (!this.closed) this.signal({ candidates });
    });
    pc.onicecandidate = (e) => {
      if (e.candidate) batch.add(e.candidate.toJSON());
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.gone(this);
    };
    pc.ondatachannel = (e) => {
      const dc = e.channel;
      dc.binaryType = 'arraybuffer';
      dc.bufferedAmountLowThreshold = SEND_LOW_WATER;
      this.dc = dc;
      dc.onopen = () => this.changed();
      dc.onclose = () => this.gone(this);
      dc.onmessage = (m) => {
        if (typeof m.data === 'string') this.onControl(m.data);
      };
      if (dc.readyState === 'open') this.changed();
    };
  }

  get connected(): boolean {
    return this.dc?.readyState === 'open';
  }

  async onSignal(payload: Record<string, unknown>) {
    const pc = this.pc;
    try {
      if (payload.sdp) {
        await pc.setRemoteDescription(payload.sdp as RTCSessionDescriptionInit);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.signal({ sdp: pc.localDescription?.toJSON() ?? answer });
        const queued = this.pendingCandidates;
        this.pendingCandidates = [];
        for (const candidate of queued) await pc.addIceCandidate(candidate).catch(() => {});
      }
      for (const candidate of candidatesIn(payload)) {
        if (pc.remoteDescription) await pc.addIceCandidate(candidate).catch(() => {});
        else this.pendingCandidates.push(candidate);
      }
    } catch (err) {
      console.warn('[SyncFlix] File stream: bad signal from viewer', err);
    }
  }

  private onControl(raw: string) {
    let message: Record<string, unknown> | null = null;
    try {
      message = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!message) return;

    if (message.t === 'req') {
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
        end > this.file.size ||
        end - start > PIECE_SIZE * 4
      ) {
        return;
      }
      this.queue.push({ id, start, end });
      void this.drain();
    } else if (message.t === 'cancel' && Array.isArray(message.ids)) {
      const ids = new Set(message.ids.map(Number));
      this.queue = this.queue.filter((r) => !ids.has(r.id));
      if (this.current !== null && ids.has(this.current)) this.cancelled.add(this.current);
    } else if (message.t === 'stat') {
      this.have = Number(message.have) || 0;
      this.ready = Boolean(message.ready);
      this.complete = Boolean(message.complete);
      this.stalled = Boolean(message.stalled);
      if (typeof message.map === 'string' && message.map.length === MAP_BUCKETS) {
        this.map = message.map;
      }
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

  private async drain() {
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.queue.length && !this.closed) {
        const dc = this.dc;
        if (!dc || dc.readyState !== 'open') return;
        const request = this.queue.shift() as SendRequest;
        this.current = request.id;

        let bytes: Uint8Array;
        try {
          bytes = new Uint8Array(await this.file.slice(request.start, request.end).arrayBuffer());
        } catch {
          // Moved, deleted, or the drive it lives on was unplugged.
          this.unreadable();
          try {
            dc.send(JSON.stringify({ t: 'err', id: request.id }));
          } catch {
            /* closing */
          }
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
    const delta = this.sent - this.lastSent;
    this.lastSent = this.sent;
    const instant = delta / (TICK_MS / 1000);
    const next = this.rate === 0 ? instant : this.rate * 0.7 + instant * 0.3;
    this.rate = next < 1024 ? 0 : next;
  }

  snapshot(): OutgoingPeer {
    return {
      userId: this.userId,
      username: this.username,
      connected: this.connected,
      have: this.have,
      ready: this.ready,
      complete: this.complete,
      stalled: this.stalled,
      rate: this.rate,
      map: this.map,
    };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.queue = [];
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

// ─── Manager ─────────────────────────────────────────────────────────────────

export function createFileShareManager(): FileShareManager {
  let channel: RealtimeChannel | null = null;
  let selfId = '';
  let unsubscribers: (() => void)[] = [];

  const listeners = new Set<() => void>();
  let snapshot: FileShareSnapshot = EMPTY;

  let remoteOffer: StreamOffer | null = null;
  let receiver: Receiver | null = null;

  let seeding: { offer: StreamOffer; file: File; unreadable: boolean } | null = null;
  const peers = new Map<string, SeedPeer>();

  let ticker: number | null = null;
  let lastAnnounce = 0;

  const emit = () => {
    const outgoingPeers = seeding ? [...peers.values()].map((p) => p.snapshot()) : [];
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
        for (const peer of peers.values()) peer.tick();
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

  const closePeers = () => {
    for (const peer of peers.values()) peer.close();
    peers.clear();
  };

  const dropReceiver = () => {
    if (!receiver) return;
    receiver.close();
    receiver = null;
  };

  // ── Incoming room messages ──

  const onShare = (payload: Record<string, unknown>, senderId: string, senderName: string) => {
    if (senderId === selfId) return;
    const kind = payload.kind;

    if (kind === 'query') {
      announce();
      return;
    }

    if (kind === 'offer' && isOffer(payload.offer)) {
      const offer: StreamOffer = { ...payload.offer, from: senderId, fromName: senderName };
      // Re-announcements are frequent and identical; keeping the same object
      // for them is what stops every consumer treating each as a new offer.
      const same = remoteOffer !== null && JSON.stringify(remoteOffer) === JSON.stringify(offer);
      if (!same) remoteOffer = offer;
      if (receiver && receiver.offer.from === offer.from) {
        if (receiver.offer.streamId !== offer.streamId) {
          // The host moved to a different file. What we were collecting is of
          // no use to anyone now.
          dropReceiver();
        } else {
          receiver.hostIsBack();
        }
      }
      if (!same) {
        syncTicker();
        emit();
      }
      return;
    }

    if (kind === 'stop') {
      if (remoteOffer && remoteOffer.from === senderId) {
        const streamId = typeof payload.streamId === 'string' ? payload.streamId : null;
        if (streamId && streamId !== remoteOffer.streamId) return;
        remoteOffer = null;
        if (receiver?.offer.from === senderId) dropReceiver();
        syncTicker();
        emit();
      }
    }
  };

  const onSignal = (payload: Record<string, unknown>, senderId: string, senderName: string) => {
    if (senderId === selfId || payload.to !== selfId) return;
    const streamId = payload.streamId;
    const session = typeof payload.session === 'string' ? payload.session : '';
    if (typeof streamId !== 'string' || !session) return;

    // From the host, about the stream we are receiving.
    if (receiver && receiver.offer.streamId === streamId && receiver.offer.from === senderId) {
      void receiver.onSignal(payload);
      return;
    }

    // From a viewer, about the stream we are sending.
    if (!seeding || seeding.offer.streamId !== streamId) return;
    const active = seeding;
    const peer = peers.get(senderId);

    if (payload.sdp) {
      // A new offer is always a fresh attempt: the viewer reloaded, or gave up
      // on the previous connection. The old one is not coming back.
      peer?.close();
      peers.delete(senderId);
      void loadIceServers().then((ice) => {
        if (seeding !== active || !channel) return;
        if (peers.get(senderId)?.session === session) return;
        peers.get(senderId)?.close();
        const created = new SeedPeer(
          senderId,
          senderName,
          session,
          ice.servers,
          active.file,
          (body) => channel?.broadcast('FILE_SIGNAL', { to: senderId, streamId, session, ...body }),
          emit,
          (lost) => {
            if (peers.get(lost.userId) !== lost) return;
            lost.close();
            peers.delete(lost.userId);
            emit();
          },
          () => {
            if (seeding === active && !active.unreadable) {
              active.unreadable = true;
              emit();
            }
          }
        );
        peers.set(senderId, created);
        const early = earlyCandidates.get(`${senderId}:${session}`) ?? [];
        earlyCandidates.delete(`${senderId}:${session}`);
        void created.onSignal(payload).then(() => {
          if (early.length) void created.onSignal({ candidates: early });
        });
        emit();
      });
      return;
    }

    const candidates = candidatesIn(payload);
    if (candidates.length) {
      if (peer && peer.session === session) {
        void peer.onSignal(payload);
      } else {
        // Candidates can outrun the offer's own setup (ICE config is fetched
        // first). Held briefly rather than dropped.
        const key = `${senderId}:${session}`;
        const list = [...(earlyCandidates.get(key) ?? []), ...candidates];
        earlyCandidates.set(key, list.slice(-60));
      }
    }
  };

  const earlyCandidates = new Map<string, RTCIceCandidateInit[]>();

  return {
    attach(nextChannel, userId) {
      channel = nextChannel;
      selfId = userId;
      unsubscribers = [
        nextChannel.subscribe('FILE_SHARE', onShare),
        nextChannel.subscribe('FILE_SIGNAL', onSignal),
      ];
    },

    detach() {
      if (seeding && channel) {
        channel.broadcast('FILE_SHARE', { kind: 'stop', streamId: seeding.offer.streamId });
      }
      for (const off of unsubscribers) off();
      unsubscribers = [];
      closePeers();
      dropReceiver();
      seeding = null;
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

    seed(file, meta) {
      const streamId = streamIdFor(file);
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
      };
      if (seeding?.offer.streamId === streamId) {
        const before = seeding.offer;
        // Same bytes, possibly a newer handle to them (the file was re-picked)
        // or metadata the player has since corrected.
        seeding.offer = offer;
        if (seeding.file !== file) {
          seeding.file = file;
          seeding.unreadable = false;
          // Open connections are reading through the old handle; viewers
          // reconnect to the new one within a moment of losing them.
          closePeers();
        }
        if (
          before.videoId !== offer.videoId ||
          before.duration !== offer.duration ||
          before.height !== offer.height
        ) {
          announce(true);
        }
        emit();
        return;
      }
      if (seeding && channel) {
        channel.broadcast('FILE_SHARE', { kind: 'stop', streamId: seeding.offer.streamId });
      }
      closePeers();
      // Sending and receiving are one seat each: a host has no use for the
      // stream it was a viewer of a moment ago.
      dropReceiver();
      seeding = { offer, file, unreadable: false };
      syncTicker();
      announce(true);
      emit();
    },

    stopSeeding() {
      if (!seeding) return;
      channel?.broadcast('FILE_SHARE', { kind: 'stop', streamId: seeding.offer.streamId });
      closePeers();
      seeding = null;
      syncTicker();
      emit();
    },

    query() {
      channel?.broadcast('FILE_SHARE', { kind: 'query' });
    },

    receive(streamId, startFraction = 0) {
      if (!remoteOffer || remoteOffer.streamId !== streamId || !channel) return;
      if (receiver) {
        if (receiver.offer.streamId === streamId && receiver.offer.from === remoteOffer.from) {
          receiver.setWanted(true);
          return;
        }
        dropReceiver();
      }
      receiver = new Receiver(
        remoteOffer,
        startFraction,
        (payload) => channel?.broadcast('FILE_SIGNAL', payload),
        emit
      );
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
