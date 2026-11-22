/**
 * The client half of ICE configuration - see src/app/api/ice/route.ts for why
 * this is fetched rather than compiled in.
 *
 * The answer is cached for as long as the server says it is good for, because
 * every participant in a mesh call asks for it at the same moment and the
 * credentials in it are per-deployment, not per-connection. It is also fetched
 * eagerly, the moment the call manager is created: by the time somebody presses
 * Join and getUserMedia has finished with the permission prompt, the servers
 * are already in hand and the first offer carries relay candidates rather than
 * being built without them and having to restart ICE later.
 */

export interface IceConfig {
  servers: RTCIceServer[];
  /** True when a TURN relay is among them. False means STUN only. */
  relay: boolean;
  /**
   * True when this is the local stand-in rather than an answer from the
   * endpoint - an offline start, a timed-out fetch. The call manager asks again
   * sooner when it is holding one of these, so a blip at page load doesn't
   * leave a whole evening's call without its relay.
   */
  fallback?: boolean;
}

interface IceConfigResponse {
  iceServers?: RTCIceServer[];
  relay?: boolean;
  ttl?: number;
  provider?: string;
}

/**
 * What to use when the endpoint can't be reached at all - an offline start, a
 * deploy mid-flight, a room opened from a build without the route.
 *
 * Deliberately the same public STUN the server would have answered with, plus
 * whatever `NEXT_PUBLIC_TURN_*` names if this deployment still sets it. What is
 * pointedly absent is the old OpenRelay fallback: that service is gone and its
 * hostname no longer resolves, so listing it did not provide a relay, it only
 * made every connection wait out three dead DNS lookups before it could finish
 * gathering.
 */
export function fallbackIceConfig(): IceConfig {
  const servers: RTCIceServer[] = [
    {
      urls: [
        'stun:stun.cloudflare.com:3478',
        'stun:stun.l.google.com:19302',
        'stun:stun1.l.google.com:19302',
      ],
    },
  ];

  const url = process.env.NEXT_PUBLIC_TURN_URL;
  if (!url) return { servers, relay: false, fallback: true };

  servers.push({
    urls: url
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean),
    username: process.env.NEXT_PUBLIC_TURN_USERNAME,
    credential: process.env.NEXT_PUBLIC_TURN_CREDENTIAL,
  });
  return { servers, relay: true, fallback: true };
}

/** The endpoint answered this, and it stays good until `expiresAt`. */
let cached: { config: IceConfig; expiresAt: number } | null = null;
/** The request in flight, so a room full of tiles asks for it once. */
let inflight: Promise<IceConfig> | null = null;

/** The fetch is bounded: a slow endpoint must not delay a join. */
const FETCH_TIMEOUT_MS = 5000;

async function fetchIceConfig(): Promise<IceConfig> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch('/api/ice', { signal: abort.signal, cache: 'no-store' });
    if (!response.ok) throw new Error(`/api/ice responded ${response.status}`);
    const body = (await response.json()) as IceConfigResponse;
    const servers = Array.isArray(body.iceServers) ? body.iceServers : [];
    if (servers.length === 0) throw new Error('/api/ice returned no servers');

    const config: IceConfig = { servers, relay: body.relay === true };
    cached = { config, expiresAt: Date.now() + Math.max(60, body.ttl ?? 600) * 1000 };
    // The one line that answers "why won't this call connect": a room whose
    // provider is `none` cannot join two devices on different networks, and
    // that is a deployment setting rather than anything the two of them did.
    console.info(
      `[SyncFlix] ICE: provider=${body.provider ?? 'unknown'} relay=${config.relay ? 'yes' : 'no (STUN only - calls across different networks may not connect)'}`
    );
    return config;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The ICE servers to build connections with. Never rejects: a failure here
 * leaves the call on STUN, which is worse than a relay but far better than no
 * call at all.
 */
export function loadIceServers(): Promise<IceConfig> {
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.config);
  if (inflight) return inflight;

  inflight = fetchIceConfig()
    .catch((err) => {
      console.warn('[SyncFlix] Could not load ICE servers, falling back to STUN:', err);
      return fallbackIceConfig();
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}
