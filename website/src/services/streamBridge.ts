/**
 * The page's half of the stream worker (public/syncflix-stream-sw.js).
 *
 * The worker turns a <video> element's range requests into questions for this
 * module; this module answers them from whatever `StreamSource` is registered
 * under the stream's id. The source is free to take its time - a read for bytes
 * the host has not sent yet simply stays pending until they land, and the
 * element shows its own buffering spinner in the meantime, exactly as it would
 * for a slow server.
 */

/** Something that can produce bytes of a file, possibly after a wait. */
export interface StreamSource {
  size: number;
  mime: string;
  /**
   * Bytes starting at `position` - at least one, at most `maxLength`. Resolves
   * once they exist; rejects if `signal` aborts first.
   */
  read: (position: number, maxLength: number, signal: AbortSignal) => Promise<ArrayBuffer>;
}

const WORKER_URL = '/syncflix-stream-sw.js';
const STREAM_PREFIX = '/__syncflix-stream/';
/** Most bytes handed over per pull. Small enough that a seek is not left waiting behind one. */
const MAX_CHUNK = 512 * 1024;
/** How often the worker is poked while a stream is live, so it is not stopped for idling. */
const KEEPALIVE_MS = 20_000;
/** How long a first-time registration gets to take control of this page. */
const CONTROL_TIMEOUT_MS = 6000;

const sources = new Map<string, StreamSource>();
let listening = false;
let keepalive: number | null = null;
let ensured: Promise<boolean> | null = null;

/** The URL a <video> element plays a stream from. */
export function streamUrl(streamId: string, fileName: string): string {
  return `${STREAM_PREFIX}${streamId}/${encodeURIComponent(fileName)}`;
}

/** True for a URL minted by `streamUrl`. */
export function isStreamUrl(url: string | null | undefined): boolean {
  return typeof url === 'string' && url.startsWith(STREAM_PREFIX);
}

interface OpenRequest {
  type: 'syncflix-stream-open';
  streamId: string;
  range: { start?: number; end?: number | null; suffix?: number } | null;
}

function onWorkerMessage(event: MessageEvent) {
  const data = event.data as OpenRequest | undefined;
  if (data?.type !== 'syncflix-stream-open') return;
  const port = event.ports[0];
  if (!port) return;

  const source = sources.get(data.streamId);
  if (!source) {
    port.postMessage({ ok: false });
    return;
  }

  const { size } = source;
  let start = 0;
  let end = size - 1;
  if (data.range) {
    if (typeof data.range.suffix === 'number') {
      start = Math.max(0, size - data.range.suffix);
    } else {
      start = data.range.start ?? 0;
      if (typeof data.range.end === 'number') end = Math.min(data.range.end, size - 1);
    }
  }
  if (start >= size || start > end) {
    port.postMessage({ ok: true, unsatisfiable: true, size });
    return;
  }

  port.postMessage({ ok: true, size, start, end, mime: source.mime });

  let position = start;
  let busy = false;
  const abort = new AbortController();

  port.onmessage = async (message: MessageEvent) => {
    const type = (message.data as { type?: string } | undefined)?.type;
    if (type === 'cancel') {
      abort.abort();
      port.close();
      return;
    }
    if (type !== 'pull' || busy) return;
    if (position > end) {
      port.postMessage({ done: true });
      port.close();
      return;
    }
    busy = true;
    try {
      const chunk = await source.read(
        position,
        Math.min(MAX_CHUNK, end - position + 1),
        abort.signal
      );
      position += chunk.byteLength;
      port.postMessage({ chunk }, [chunk]);
    } catch (err) {
      if (!abort.signal.aborted) {
        port.postMessage({ error: err instanceof Error ? err.message : 'Stream interrupted' });
        port.close();
      }
    } finally {
      busy = false;
    }
  };
}

function listen() {
  if (listening) return;
  listening = true;
  navigator.serviceWorker.addEventListener('message', onWorkerMessage);
  navigator.serviceWorker.startMessages();
}

/**
 * Register the stream worker and wait until it controls this page.
 *
 * Resolves false when streaming cannot work here: no service worker support
 * (some private-browsing modes), an insecure origin, or a page loaded with a
 * hard refresh - which browsers deliberately leave outside any worker's control
 * until the next ordinary load.
 */
export function ensureStreamWorker(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return Promise.resolve(false);
  }
  if (typeof window !== 'undefined' && !window.isSecureContext) return Promise.resolve(false);
  if (ensured) return ensured;

  const attempt = (async () => {
    try {
      listen();
      await navigator.serviceWorker.register(WORKER_URL, { scope: '/' });
      await navigator.serviceWorker.ready;
      if (navigator.serviceWorker.controller) return true;
      return await new Promise<boolean>((resolve) => {
        const timer = window.setTimeout(
          () => resolve(Boolean(navigator.serviceWorker.controller)),
          CONTROL_TIMEOUT_MS
        );
        navigator.serviceWorker.addEventListener(
          'controllerchange',
          () => {
            window.clearTimeout(timer);
            resolve(true);
          },
          { once: true }
        );
      });
    } catch (err) {
      console.warn('[SyncFlix] Stream worker unavailable:', err);
      return false;
    }
  })();

  ensured = attempt;
  // A failure is not remembered: the next attempt may be after the reload that fixes it.
  void attempt.then((ok) => {
    if (!ok && ensured === attempt) ensured = null;
  });
  return attempt;
}

/** Make a source reachable at `streamUrl(streamId, …)`. Returns the undo. */
export function registerStream(streamId: string, source: StreamSource): () => void {
  sources.set(streamId, source);
  if (keepalive === null && typeof window !== 'undefined') {
    keepalive = window.setInterval(() => {
      navigator.serviceWorker?.controller?.postMessage({ type: 'syncflix-keepalive' });
    }, KEEPALIVE_MS);
  }
  return () => {
    if (sources.get(streamId) === source) sources.delete(streamId);
    if (sources.size === 0 && keepalive !== null) {
      window.clearInterval(keepalive);
      keepalive = null;
    }
  };
}
