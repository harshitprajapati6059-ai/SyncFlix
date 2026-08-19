/**
 * The ICE servers a call should use, decided at request time rather than at
 * build time.
 *
 * Two things forced this out of the bundle and onto the server.
 *
 * The first is that a relay is not optional. STUN alone cannot get through
 * symmetric NAT, and symmetric NAT is what essentially every mobile carrier
 * hands out - so a phone on mobile data and a laptop behind a home router have
 * no direct path to each other at all. Without a TURN relay that pair does not
 * connect slowly, it never connects: both ends sit on "Connecting…" while the
 * watchdog restarts ICE at them forever. The relay this app used to fall back
 * on (the free OpenRelay service) has been withdrawn and its hostname no longer
 * even resolves, which is worse than having none configured: every connection
 * spent its gathering phase waiting on DNS lookups that could never answer,
 * which is where the "eventually connects, after a very long time" came from.
 *
 * The second is that a usable relay needs credentials, and good ones are
 * short-lived. Minting them here means they can be rotated by the provider on
 * every call, and that the API token that mints them stays on the server. The
 * credentials themselves necessarily reach the browser - that is what they are
 * for - but the key that makes more of them does not.
 *
 * Nothing here is required for the app to run: with no provider configured this
 * answers with STUN only and says so in `relay`, which is exactly the situation
 * every same-network call is already fine with.
 */

import { NextResponse } from 'next/server';

/** Credentials are per-request and short-lived, so nothing may cache this. */
export const dynamic = 'force-dynamic';

export interface IceConfigResponse {
  iceServers: RTCIceServer[];
  /** True when at least one of them is a TURN relay rather than bare STUN. */
  relay: boolean;
  /** Seconds the client may reuse this answer for before asking again. */
  ttl: number;
  /** Which provider answered, for the console line the client logs. */
  provider: 'cloudflare' | 'metered' | 'static' | 'none';
}

/**
 * Public STUN, always included.
 *
 * Two servers rather than one because a STUN lookup that goes unanswered
 * delays the whole gathering phase, and rather than five because each one is
 * another request to wait on. Cloudflare's sits alongside Google's so that a
 * network which blocks one still resolves a reflexive candidate from the other.
 */
const STUN_SERVERS: RTCIceServer[] = [
  {
    urls: [
      'stun:stun.cloudflare.com:3478',
      'stun:stun.l.google.com:19302',
      'stun:stun1.l.google.com:19302',
    ],
  },
];

/** How long clients may reuse an answer. Well inside every provider's TTL. */
const CLIENT_TTL_SECONDS = 600;

/** Credentials are asked for with this lifetime where the provider takes one. */
const CREDENTIAL_TTL_SECONDS = 86_400;

/** A provider that hangs must not hold up a join - answer with STUN and move on. */
const PROVIDER_TIMEOUT_MS = 4000;

function answer(
  iceServers: RTCIceServer[],
  provider: IceConfigResponse['provider']
): NextResponse<IceConfigResponse> {
  const relay = iceServers.some((server) => {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    return urls.some((url) => url.startsWith('turn:') || url.startsWith('turns:'));
  });
  return NextResponse.json(
    { iceServers, relay, ttl: CLIENT_TTL_SECONDS, provider: relay ? provider : 'none' },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

async function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), PROVIDER_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: abort.signal, cache: 'no-store' });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Cloudflare Realtime TURN. One key id and one API token, and it answers with a
 * ready-made server list on every call - UDP, TCP and TLS on 443, which is the
 * combination that gets out of a network that only allows what looks like https.
 */
async function fromCloudflare(): Promise<RTCIceServer[] | null> {
  const keyId = process.env.CLOUDFLARE_TURN_KEY_ID;
  const token = process.env.CLOUDFLARE_TURN_API_TOKEN;
  if (!keyId || !token) return null;

  const response = await fetchWithTimeout(
    `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: CREDENTIAL_TTL_SECONDS }),
    }
  );
  if (!response.ok) {
    throw new Error(`Cloudflare TURN responded ${response.status}`);
  }
  const body = (await response.json()) as { iceServers?: RTCIceServer | RTCIceServer[] };
  if (!body.iceServers) return null;
  return Array.isArray(body.iceServers) ? body.iceServers : [body.iceServers];
}

/**
 * Metered, the service the withdrawn OpenRelay belonged to. Its replacement
 * needs an account, and the credentials endpoint is per-app: the subdomain is
 * the app name from the dashboard.
 */
async function fromMetered(): Promise<RTCIceServer[] | null> {
  const apiKey = process.env.METERED_API_KEY;
  if (!apiKey) return null;
  const subdomain = process.env.METERED_SUBDOMAIN || 'global';

  const response = await fetchWithTimeout(
    `https://${subdomain}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(apiKey)}`
  );
  if (!response.ok) {
    throw new Error(`Metered TURN responded ${response.status}`);
  }
  const body = (await response.json()) as RTCIceServer[];
  return Array.isArray(body) && body.length > 0 ? body : null;
}

/**
 * A relay with fixed credentials: a self-hosted coturn, or any provider that
 * issues a long-lived username and password. `TURN_*` is read before the older
 * `NEXT_PUBLIC_TURN_*` so that a deployment can move its credentials off the
 * client bundle simply by renaming the variables.
 */
function fromStatic(): RTCIceServer[] | null {
  const urls = process.env.TURN_URL || process.env.NEXT_PUBLIC_TURN_URL;
  if (!urls) return null;
  return [
    {
      urls: urls
        .split(',')
        .map((url) => url.trim())
        .filter(Boolean),
      username: process.env.TURN_USERNAME || process.env.NEXT_PUBLIC_TURN_USERNAME,
      credential: process.env.TURN_CREDENTIAL || process.env.NEXT_PUBLIC_TURN_CREDENTIAL,
    },
  ];
}

export async function GET(): Promise<NextResponse<IceConfigResponse>> {
  const providers: {
    name: IceConfigResponse['provider'];
    get: () => Promise<RTCIceServer[] | null>;
  }[] = [
    { name: 'cloudflare', get: fromCloudflare },
    { name: 'metered', get: fromMetered },
    { name: 'static', get: async () => fromStatic() },
  ];

  for (const provider of providers) {
    try {
      const servers = await provider.get();
      if (servers?.length) return answer([...STUN_SERVERS, ...servers], provider.name);
    } catch (err) {
      // A provider that is down or misconfigured must not take the call with
      // it: fall through to the next one, and to STUN-only if none answers.
      console.warn(`[SyncFlix] TURN provider ${provider.name} failed:`, err);
    }
  }

  return answer(STUN_SERVERS, 'none');
}
