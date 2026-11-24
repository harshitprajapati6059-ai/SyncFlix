/*
 * SyncFlix stream worker.
 *
 * A <video> element can only play from a URL, and it wants to make HTTP range
 * requests against it - jump to the index at the end of an MP4, skip ahead on
 * a seek, re-read a part it dropped. A file arriving from the host over a peer
 * connection is not at a URL. This worker gives it one.
 *
 * It answers requests under /__syncflix-stream/ and nothing else. Every other
 * request falls straight through to the network exactly as if this file did
 * not exist, which is what makes it safe to register at the root scope.
 *
 * It holds no state of its own. Each request is relayed to the page that owns
 * the stream over a fresh MessageChannel, and the page feeds bytes back as it
 * has them - waiting, when it has to, for the host to send them. Stateless on
 * purpose: browsers stop idle workers at will, and a worker that remembered
 * which page owned which stream would forget the moment that happened.
 */

const PREFIX = '/__syncflix-stream/';
/** How long to wait for a page to claim a stream before answering 404. */
const OPEN_TIMEOUT_MS = 4000;

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  // Take over pages that are already open, so the first visit that registers
  // this worker can stream without a reload.
  event.waitUntil(self.clients.claim());
});

// The page pings while a stream is live. Receiving any event resets the idle
// timer that would otherwise stop this worker mid-film.
self.addEventListener('message', () => {});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(PREFIX)) return;
  event.respondWith(serve(event, url));
});

/** Parse a Range header into { start, end } (end inclusive, null = to the end). */
function parseRange(header) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, from, to] = match;
  if (from === '' && to === '') return null;
  if (from === '') return { suffix: Number(to) };
  return { start: Number(from), end: to === '' ? null : Number(to) };
}

/** Ask one page whether it owns the stream. Resolves null if it does not. */
function openOn(client, request) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve(null);
    }, OPEN_TIMEOUT_MS);
    channel.port1.onmessage = (e) => {
      clearTimeout(timer);
      if (e.data && e.data.ok) resolve({ port: channel.port1, head: e.data });
      else {
        channel.port1.close();
        resolve(null);
      }
    };
    client.postMessage({ type: 'syncflix-stream-open', ...request }, [channel.port2]);
  });
}

async function serve(event, url) {
  const streamId = url.pathname.slice(PREFIX.length).split('/')[0];
  const range = parseRange(event.request.headers.get('range'));
  const request = { streamId, range };

  // The page that made the request is almost always the owner. Fall back to
  // asking every window, which covers the cases where the browser does not
  // say who is asking.
  let opened = null;
  const asker = event.clientId ? await self.clients.get(event.clientId) : null;
  if (asker) opened = await openOn(asker, request);
  if (!opened) {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const others = windows.filter((c) => !asker || c.id !== asker.id);
    const answers = await Promise.all(others.map((c) => openOn(c, request)));
    opened = answers.find(Boolean) ?? null;
    for (const extra of answers) if (extra && extra !== opened) extra.port.close();
  }
  if (!opened) return new Response('Stream not available', { status: 404 });

  const { port, head } = opened;
  const { size, start, end, mime } = head;

  if (head.unsatisfiable) {
    port.close();
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${size}` },
    });
  }

  /** The pull currently waiting on the page, if any. */
  let pending = null;
  port.onmessage = (e) => {
    const waiter = pending;
    pending = null;
    if (waiter) waiter(e.data);
  };

  const body = new ReadableStream({
    pull(controller) {
      return new Promise((resolve) => {
        pending = (message) => {
          if (message && message.chunk) {
            controller.enqueue(new Uint8Array(message.chunk));
          } else if (message && message.done) {
            controller.close();
            port.close();
          } else {
            controller.error(new Error((message && message.error) || 'Stream interrupted'));
            port.close();
          }
          resolve();
        };
        port.postMessage({ type: 'pull' });
      });
    },
    cancel() {
      // The element moved on - a seek, or it has buffered enough for now.
      port.postMessage({ type: 'cancel' });
      port.close();
    },
  });

  const headers = {
    'Content-Type': mime || 'application/octet-stream',
    'Content-Length': String(end - start + 1),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };
  if (range) {
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    return new Response(body, { status: 206, headers });
  }
  return new Response(body, { status: 200, headers });
}
