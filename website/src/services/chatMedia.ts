/**
 * Pictures in chat, sent browser to browser.
 *
 * A chat message that carries a picture only carries its description (see
 * ChatImageRef): an id, its size, and a few hundred bytes of blurred preview.
 * The picture itself never touches the room channel or any server. Whoever
 * wants to see it asks the sender for it over an RTCDataChannel, the same
 * transport the file stream uses, and holds it in memory for as long as the
 * room is open.
 *
 * It is pull, not push: the viewer opens the connection and asks by id. That
 * makes a retry the same code path as the first try, costs the sender nothing
 * for viewers who never scroll the picture into existence, and means one
 * connection per pair carries every picture between them.
 *
 * Signalling rides the room channel as CHAT_MEDIA_SIGNAL, addressed to one
 * person. `role` says which end is speaking: 'want' is the viewer (who always
 * makes the offer, so the two ends can never both offer at once), 'have' is
 * the sender answering.
 */

import type { RealtimeChannel } from '@/services/realtimeService';
import { loadIceServers } from '@/services/iceServers';
import type { ChatImageRef } from '@/types/room';

// ─── Limits ──────────────────────────────────────────────────────────────────

/** Largest file the picker will even try to read. */
export const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
/** Largest picture that is ever sent or accepted, after preparation. */
export const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
/** Longest side of a picture as sent. A screenshot stays readable at this. */
const MAX_SIDE = 1920;
/** A picture already this small and this light goes as it is, untouched. */
const KEEP_ORIGINAL_BYTES = 700 * 1024;
/** Longest side of the inline preview. */
const THUMB_SIDE = 28;
/** Ceiling on a preview arriving off the wire. */
const MAX_THUMB_CHARS = 6000;

const SEND_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

/** Bytes per data-channel message. Small enough for every browser's ceiling. */
const FRAME_BYTES = 32 * 1024;
const SEND_HIGH_WATER = 1024 * 1024;
const SEND_LOW_WATER = 256 * 1024;
/** A connection that has not opened by now is given up on. */
const CONNECT_TIMEOUT_MS = 15_000;
/** A transfer that has gone this long without a byte is given up on. */
const STALL_TIMEOUT_MS = 15_000;
/** A connection with nothing left to fetch is closed after this. */
const IDLE_CLOSE_MS = 45_000;
/** Pictures of our own kept to hand out. Oldest are dropped past this. */
const MAX_HELD = 60;

// ─── Public shapes ───────────────────────────────────────────────────────────

export type ChatImageStatus =
  /** On its way from the sender. */
  | 'loading'
  /** Here; `url` is a blob: URL an <img> can show. */
  | 'ready'
  /** Could not be fetched this time. Asking again may work. */
  | 'failed'
  /** The sender no longer has it (they reloaded, or left). */
  | 'gone';

export interface ChatImageState {
  status: ChatImageStatus;
  url: string | null;
  /** 0 to 1 while loading. */
  progress: number;
}

export interface ChatMediaManager {
  attach: (channel: RealtimeChannel, selfId: string) => void;
  detach: () => void;
  subscribe: (listener: () => void) => () => void;
  /** State of one picture. The same object until something about it changes. */
  get: (id: string) => ChatImageState | undefined;
  /** Sender: hold a picture and hand it to whoever asks. */
  add: (id: string, blob: Blob) => void;
  /** Viewer: fetch a picture from the person who sent it. Safe to call again. */
  fetch: (ref: ChatImageRef, fromUserId: string) => void;
  /** Viewer: try a failed picture again. */
  retry: (ref: ChatImageRef, fromUserId: string) => void;
  /** Drop a picture - the message was deleted. */
  forget: (id: string) => void;
}

// ─── Preparing a picture to send ─────────────────────────────────────────────

export interface PreparedImage {
  blob: Blob;
  w: number;
  h: number;
  mime: string;
  thumb: string;
}

async function decode(
  source: Blob
): Promise<{ draw: CanvasImageSource; w: number; h: number; done: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      // from-image, so a phone photo taken sideways arrives the right way up.
      const bitmap = await createImageBitmap(source, { imageOrientation: 'from-image' });
      return { draw: bitmap, w: bitmap.width, h: bitmap.height, done: () => bitmap.close() };
    } catch {
      /* fall through to an <img>, which decodes a few formats this cannot */
    }
  }
  const url = URL.createObjectURL(source);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('undecodable'));
      img.src = url;
    });
    return { draw: img, w: img.naturalWidth, h: img.naturalHeight, done: () => {} };
  } finally {
    // The decoded <img> keeps its pixels; the URL is only needed to load it.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

function canvasOf(draw: CanvasImageSource, w: number, h: number, fill: string | null) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w));
  canvas.height = Math.max(1, Math.round(h));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no canvas');
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(draw, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function toBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('encode failed'))), mime, quality);
  });
}

/**
 * Turn whatever was pasted or picked into something worth sending: scaled down
 * to a sane size, re-encoded if it is heavy, with a blurred preview to match.
 * Rejects when the file is not a picture this browser can read.
 */
export async function prepareChatImage(source: Blob): Promise<PreparedImage> {
  if (source.size > MAX_SOURCE_BYTES) throw new Error('too-large');
  const decoded = await decode(source);
  try {
    const { w, h } = decoded;
    if (!w || !h) throw new Error('undecodable');

    const thumbScale = THUMB_SIDE / Math.max(w, h);
    const thumb = canvasOf(decoded.draw, w * thumbScale, h * thumbScale, '#1f1f24').toDataURL(
      'image/jpeg',
      0.6
    );

    const longest = Math.max(w, h);
    // Re-encoding a GIF keeps one frame of it. Whatever fits goes as it is.
    if (source.type === 'image/gif' && source.size <= MAX_IMAGE_BYTES) {
      return { blob: source, w, h, mime: source.type, thumb };
    }
    // Light, modest pictures go untouched - which also keeps a GIF moving and
    // a PNG's transparency intact.
    if (
      SEND_MIMES.includes(source.type) &&
      source.size <= KEEP_ORIGINAL_BYTES &&
      longest <= MAX_SIDE * 1.25
    ) {
      return { blob: source, w, h, mime: source.type, thumb };
    }

    const scale = Math.min(1, MAX_SIDE / longest);
    const outW = Math.round(w * scale);
    const outH = Math.round(h * scale);
    // JPEG has no transparency; white is what a see-through screenshot expects.
    const canvas = canvasOf(decoded.draw, outW, outH, '#ffffff');
    let blob = await toBlob(canvas, 'image/jpeg', 0.86);
    if (blob.size > MAX_IMAGE_BYTES) blob = await toBlob(canvas, 'image/jpeg', 0.6);
    if (blob.size > MAX_IMAGE_BYTES) throw new Error('too-large');
    return { blob, w: outW, h: outH, mime: 'image/jpeg', thumb };
  } finally {
    decoded.done();
  }
}

/** Validates a picture description off the wire. Untrusted, like every payload. */
export function readImageRef(raw: unknown): ChatImageRef | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const w = Number(r.w);
  const h = Number(r.h);
  const size = Number(r.size);
  if (typeof r.id !== 'string' || !r.id || r.id.length > 120) return null;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1 || w > 20000 || h > 20000) {
    return null;
  }
  if (!Number.isFinite(size) || size < 1 || size > MAX_IMAGE_BYTES) return null;
  const mime = typeof r.mime === 'string' && SEND_MIMES.includes(r.mime) ? r.mime : 'image/jpeg';
  const thumb =
    typeof r.thumb === 'string' &&
    r.thumb.length <= MAX_THUMB_CHARS &&
    /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(r.thumb)
      ? r.thumb
      : '';
  return { id: r.id, w: Math.round(w), h: Math.round(h), size, mime, thumb };
}

// ─── Plumbing shared by both ends ────────────────────────────────────────────

/** See fileShare's batcher: one message per candidate can lose some to the rate limit. */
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

type Signal = (body: Record<string, unknown>) => void;

// ─── Viewer end: one connection to one sender ────────────────────────────────

interface Wanted {
  ref: ChatImageRef;
  chunks: ArrayBuffer[];
  received: number;
  /** Size the sender announced; the description's until then. */
  size: number;
  mime: string;
  started: boolean;
}

class FetchLink {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private queue: Wanted[] = [];
  private current: Wanted | null = null;
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private batch = candidateBatcher((candidates) => {
    if (!this.closed) this.signal({ candidates });
  });
  private connectTimer: number | null = null;
  private stallTimer: number | null = null;
  private idleTimer: number | null = null;
  closed = false;

  constructor(
    readonly ownerId: string,
    readonly session: string,
    private readonly signal: Signal,
    private readonly progress: (id: string, fraction: number) => void,
    private readonly done: (id: string, blob: Blob) => void,
    private readonly failed: (id: string, gone: boolean) => void,
    private readonly ended: (link: FetchLink) => void
  ) {
    this.connectTimer = window.setTimeout(() => this.close(), CONNECT_TIMEOUT_MS);
    void this.open();
  }

  private async open() {
    try {
      const ice = await loadIceServers();
      if (this.closed) return;
      const pc = new RTCPeerConnection({ iceServers: ice.servers });
      this.pc = pc;
      pc.onicecandidate = (e) => {
        if (e.candidate) this.batch.add(e.candidate.toJSON());
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.close();
      };
      const dc = pc.createDataChannel('chat-media', { ordered: true });
      dc.binaryType = 'arraybuffer';
      this.dc = dc;
      dc.onopen = () => {
        if (this.connectTimer !== null) window.clearTimeout(this.connectTimer);
        this.connectTimer = null;
        this.pump();
      };
      dc.onclose = () => this.close();
      dc.onmessage = (m) => this.onMessage(m.data);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (this.closed) return;
      this.signal({ sdp: pc.localDescription?.toJSON() ?? offer });
    } catch (err) {
      console.warn('[SyncFlix] Chat picture: could not open a connection', err);
      this.close();
    }
  }

  async onSignal(payload: Record<string, unknown>) {
    const pc = this.pc;
    if (!pc || this.closed) return;
    try {
      if (payload.sdp && !pc.remoteDescription) {
        await pc.setRemoteDescription(payload.sdp as RTCSessionDescriptionInit);
        const queued = this.pendingCandidates;
        this.pendingCandidates = [];
        for (const candidate of queued) await pc.addIceCandidate(candidate).catch(() => {});
      }
      if (Array.isArray(payload.candidates)) {
        for (const candidate of payload.candidates as RTCIceCandidateInit[]) {
          if (pc.remoteDescription) await pc.addIceCandidate(candidate).catch(() => {});
          else this.pendingCandidates.push(candidate);
        }
      }
    } catch (err) {
      console.warn('[SyncFlix] Chat picture: bad signal from sender', err);
    }
  }

  has(id: string): boolean {
    return this.current?.ref.id === id || this.queue.some((w) => w.ref.id === id);
  }

  want(ref: ChatImageRef) {
    if (this.closed || this.has(ref.id)) return;
    this.queue.push({
      ref,
      chunks: [],
      received: 0,
      size: ref.size,
      mime: ref.mime,
      started: false,
    });
    if (this.idleTimer !== null) window.clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.pump();
  }

  private armStall() {
    if (this.stallTimer !== null) window.clearTimeout(this.stallTimer);
    this.stallTimer = window.setTimeout(() => this.close(), STALL_TIMEOUT_MS);
  }

  private pump() {
    const dc = this.dc;
    if (this.closed || !dc || dc.readyState !== 'open' || this.current) return;
    const next = this.queue.shift();
    if (!next) {
      if (this.stallTimer !== null) window.clearTimeout(this.stallTimer);
      this.stallTimer = null;
      this.idleTimer = window.setTimeout(() => this.close(), IDLE_CLOSE_MS);
      return;
    }
    this.current = next;
    this.armStall();
    try {
      dc.send(JSON.stringify({ t: 'get', id: next.ref.id }));
    } catch {
      this.close();
    }
  }

  private finish(result: 'done' | 'failed' | 'gone') {
    const item = this.current;
    this.current = null;
    if (!item) return;
    if (result === 'done') {
      this.done(item.ref.id, new Blob(item.chunks, { type: item.mime }));
    } else {
      this.failed(item.ref.id, result === 'gone');
    }
    this.pump();
  }

  private onMessage(data: unknown) {
    const item = this.current;
    if (!item) return;
    this.armStall();
    if (typeof data === 'string') {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(data) as Record<string, unknown>;
      } catch {
        return;
      }
      if (message.id !== item.ref.id) return;
      if (message.t === 'head') {
        const size = Number(message.size);
        if (!Number.isFinite(size) || size < 1 || size > MAX_IMAGE_BYTES) {
          this.finish('failed');
          return;
        }
        item.size = size;
        if (typeof message.mime === 'string' && SEND_MIMES.includes(message.mime)) {
          item.mime = message.mime;
        }
        item.started = true;
      } else if (message.t === 'end') {
        this.finish(item.started && item.received === item.size ? 'done' : 'failed');
      } else if (message.t === 'missing') {
        this.finish('gone');
      }
      return;
    }
    if (!(data instanceof ArrayBuffer) || !item.started) return;
    item.received += data.byteLength;
    // More than was announced is not a picture we asked for.
    if (item.received > item.size) {
      this.finish('failed');
      return;
    }
    item.chunks.push(data);
    this.progress(item.ref.id, item.received / item.size);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.batch.cancel();
    for (const t of [this.connectTimer, this.stallTimer, this.idleTimer]) {
      if (t !== null) window.clearTimeout(t);
    }
    const lost = [...(this.current ? [this.current] : []), ...this.queue];
    this.current = null;
    this.queue = [];
    try {
      this.dc?.close();
    } catch {
      /* already closed */
    }
    try {
      this.pc?.close();
    } catch {
      /* already closed */
    }
    for (const item of lost) this.failed(item.ref.id, false);
    this.ended(this);
  }
}

// ─── Sender end: one connection to one viewer ────────────────────────────────

class ServePeer {
  private pc: RTCPeerConnection;
  private dc: RTCDataChannel | null = null;
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private queue: string[] = [];
  private sending = false;
  private batch = candidateBatcher((candidates) => {
    if (!this.closed) this.signal({ candidates });
  });
  private openTimer: number;
  closed = false;

  constructor(
    readonly key: string,
    iceServers: RTCIceServer[],
    private readonly signal: Signal,
    private readonly lookup: (id: string) => Blob | undefined,
    private readonly ended: (peer: ServePeer) => void
  ) {
    const pc = new RTCPeerConnection({ iceServers });
    this.pc = pc;
    pc.onicecandidate = (e) => {
      if (e.candidate) this.batch.add(e.candidate.toJSON());
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.close();
    };
    pc.ondatachannel = (e) => {
      const dc = e.channel;
      dc.binaryType = 'arraybuffer';
      dc.bufferedAmountLowThreshold = SEND_LOW_WATER;
      this.dc = dc;
      dc.onopen = () => window.clearTimeout(this.openTimer);
      dc.onclose = () => this.close();
      dc.onmessage = (m) => {
        if (typeof m.data !== 'string') return;
        try {
          const message = JSON.parse(m.data) as Record<string, unknown>;
          if (message.t === 'get' && typeof message.id === 'string' && this.queue.length < 50) {
            this.queue.push(message.id);
            void this.drain();
          }
        } catch {
          /* not ours */
        }
      };
      if (dc.readyState === 'open') window.clearTimeout(this.openTimer);
    };
    this.openTimer = window.setTimeout(() => this.close(), CONNECT_TIMEOUT_MS * 2);
  }

  async onSignal(payload: Record<string, unknown>) {
    const pc = this.pc;
    if (this.closed) return;
    try {
      if (payload.sdp && !pc.remoteDescription) {
        await pc.setRemoteDescription(payload.sdp as RTCSessionDescriptionInit);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.signal({ sdp: pc.localDescription?.toJSON() ?? answer });
        const queued = this.pendingCandidates;
        this.pendingCandidates = [];
        for (const candidate of queued) await pc.addIceCandidate(candidate).catch(() => {});
      }
      if (Array.isArray(payload.candidates)) {
        for (const candidate of payload.candidates as RTCIceCandidateInit[]) {
          if (pc.remoteDescription) await pc.addIceCandidate(candidate).catch(() => {});
          else this.pendingCandidates.push(candidate);
        }
      }
    } catch (err) {
      console.warn('[SyncFlix] Chat picture: bad signal from viewer', err);
    }
  }

  private waitForRoom(dc: RTCDataChannel): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        dc.removeEventListener('bufferedamountlow', done);
        window.clearInterval(poll);
        resolve();
      };
      const poll = window.setInterval(() => {
        if (dc.readyState !== 'open' || dc.bufferedAmount <= SEND_LOW_WATER) done();
      }, 200);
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
        const id = this.queue.shift() as string;
        const blob = this.lookup(id);
        if (!blob) {
          dc.send(JSON.stringify({ t: 'missing', id }));
          continue;
        }
        const bytes = await blob.arrayBuffer();
        if (dc.readyState !== 'open' || this.closed) return;
        dc.send(JSON.stringify({ t: 'head', id, size: bytes.byteLength, mime: blob.type }));
        for (let offset = 0; offset < bytes.byteLength; offset += FRAME_BYTES) {
          if (dc.bufferedAmount > SEND_HIGH_WATER) await this.waitForRoom(dc);
          if (dc.readyState !== 'open' || this.closed) return;
          dc.send(bytes.slice(offset, Math.min(offset + FRAME_BYTES, bytes.byteLength)));
        }
        dc.send(JSON.stringify({ t: 'end', id }));
      }
    } catch (err) {
      console.warn('[SyncFlix] Chat picture: send failed', err);
      this.close();
    } finally {
      this.sending = false;
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.batch.cancel();
    window.clearTimeout(this.openTimer);
    this.queue = [];
    try {
      this.dc?.close();
    } catch {
      /* already closed */
    }
    try {
      this.pc.close();
    } catch {
      /* already closed */
    }
    this.ended(this);
  }
}

// ─── The manager ─────────────────────────────────────────────────────────────

export function createChatMediaManager(): ChatMediaManager {
  let channel: RealtimeChannel | null = null;
  let selfId = '';
  let unsubscribe: (() => void) | null = null;
  let sessionSeq = 0;

  const listeners = new Set<() => void>();
  const states = new Map<string, ChatImageState>();
  /** Pictures we sent, kept to hand out. Insertion order is age. */
  const held = new Map<string, Blob>();
  /** Pictures deleted while still on their way in. */
  const forgotten = new Set<string>();
  const links = new Map<string, FetchLink>();
  const peers = new Map<string, ServePeer>();
  /** Viewers whose connection is still being built, and what they sent meanwhile. */
  const starting = new Map<string, Record<string, unknown>[]>();

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const setState = (id: string, next: ChatImageState) => {
    const prev = states.get(id);
    if (prev?.url && prev.url !== next.url) URL.revokeObjectURL(prev.url);
    states.set(id, next);
    emit();
  };

  const linkTo = (ownerId: string): FetchLink | null => {
    const existing = links.get(ownerId);
    if (existing && !existing.closed) return existing;
    const ch = channel;
    if (!ch) return null;
    const session = `${selfId.slice(0, 8)}-${Date.now().toString(36)}-${++sessionSeq}`;
    const link = new FetchLink(
      ownerId,
      session,
      (body) => ch.broadcast('CHAT_MEDIA_SIGNAL', { to: ownerId, role: 'want', session, ...body }),
      (id, fraction) => {
        const state = states.get(id);
        if (!state || state.status !== 'loading') return;
        // A handful of steps is all a progress ring can show; fewer renders.
        const stepped = Math.floor(fraction * 20) / 20;
        if (stepped !== state.progress) setState(id, { ...state, progress: stepped });
      },
      (id, blob) => {
        if (forgotten.has(id)) return;
        setState(id, { status: 'ready', url: URL.createObjectURL(blob), progress: 1 });
      },
      (id, gone) => {
        if (forgotten.has(id) || states.get(id)?.status === 'ready') return;
        setState(id, { status: gone ? 'gone' : 'failed', url: null, progress: 0 });
      },
      (ended) => {
        if (links.get(ownerId) === ended) links.delete(ownerId);
      }
    );
    links.set(ownerId, link);
    return link;
  };

  const startFetch = (ref: ChatImageRef, fromUserId: string) => {
    if (forgotten.has(ref.id)) return;
    setState(ref.id, { status: 'loading', url: null, progress: 0 });
    const link = linkTo(fromUserId);
    if (!link) {
      setState(ref.id, { status: 'failed', url: null, progress: 0 });
      return;
    }
    link.want(ref);
  };

  const onSignal = (payload: Record<string, unknown>, fromId: string) => {
    if (payload.to !== selfId || !fromId || fromId === selfId) return;
    const session = typeof payload.session === 'string' ? payload.session : '';
    if (!session) return;

    if (payload.role === 'have') {
      const link = links.get(fromId);
      if (link && link.session === session) void link.onSignal(payload);
      return;
    }
    if (payload.role !== 'want') return;

    const key = `${fromId}|${session}`;
    const existing = peers.get(key);
    if (existing) {
      void existing.onSignal(payload);
      return;
    }
    // The connection for this viewer is being set up (see below). Their ICE
    // candidates follow the offer by a fraction of a second and can easily
    // land in that gap; dropped, the two ends may be left with no route to
    // each other - on different networks the relay candidate is the route.
    const waiting = starting.get(key);
    if (waiting) {
      waiting.push(payload);
      return;
    }
    // Only an offer starts a connection; stray candidates for one that has
    // already closed must not open a new one.
    if (!payload.sdp) return;
    const ch = channel;
    if (!ch || peers.size + starting.size >= 64) return;
    const queued: Record<string, unknown>[] = [];
    starting.set(key, queued);
    void loadIceServers().then((ice) => {
      starting.delete(key);
      if (channel !== ch || peers.has(key)) return;
      const peer = new ServePeer(
        key,
        ice.servers,
        (body) => ch.broadcast('CHAT_MEDIA_SIGNAL', { to: fromId, role: 'have', session, ...body }),
        (id) => held.get(id),
        (ended) => {
          if (peers.get(key) === ended) peers.delete(key);
        }
      );
      peers.set(key, peer);
      // In order: the offer first, then whatever arrived while we were busy.
      void peer.onSignal(payload).then(async () => {
        for (const later of queued) await peer.onSignal(later);
      });
    });
  };

  return {
    attach(nextChannel, userId) {
      unsubscribe?.();
      channel = nextChannel;
      selfId = userId;
      unsubscribe = nextChannel.subscribe('CHAT_MEDIA_SIGNAL', (payload, fromId) =>
        onSignal(payload, fromId)
      );
    },

    detach() {
      unsubscribe?.();
      unsubscribe = null;
      channel = null;
      for (const link of [...links.values()]) link.close();
      for (const peer of [...peers.values()]) peer.close();
      links.clear();
      peers.clear();
      starting.clear();
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    get: (id) => states.get(id),

    add(id, blob) {
      held.set(id, blob);
      while (held.size > MAX_HELD) {
        const oldest = held.keys().next().value as string;
        held.delete(oldest);
      }
      setState(id, { status: 'ready', url: URL.createObjectURL(blob), progress: 1 });
    },

    fetch(ref, fromUserId) {
      if (states.has(ref.id)) return;
      startFetch(ref, fromUserId);
    },

    retry(ref, fromUserId) {
      const state = states.get(ref.id);
      if (state && (state.status === 'ready' || state.status === 'loading')) return;
      startFetch(ref, fromUserId);
    },

    forget(id) {
      forgotten.add(id);
      held.delete(id);
      const state = states.get(id);
      if (state?.url) URL.revokeObjectURL(state.url);
      if (states.delete(id)) emit();
    },
  };
}
