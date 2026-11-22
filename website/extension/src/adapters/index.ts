/**
 * The adapter registry - one entry per platform (project rule). Shared by the
 * sync engine, the sidebar host, the bridge (to recognise the streaming page
 * that docked it) and the worker (to vet video links a page hands it).
 */

import { netflixAdapter } from './netflix';
import { primeVideoAdapter } from './primevideo';
import { youtubeAdapter } from './youtube';
import type { PlatformAdapter } from './types';

export const ADAPTERS: readonly PlatformAdapter[] = [
  youtubeAdapter,
  netflixAdapter,
  primeVideoAdapter,
];

/** The adapter that owns `hostname`, if any. */
export function adapterForHost(hostname: string): PlatformAdapter | undefined {
  return ADAPTERS.find((a) => a.matches(hostname));
}

/** True for an https URL on a platform we have an adapter for. */
export function isStreamingUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && adapterForHost(url.hostname) !== undefined;
  } catch {
    return false;
  }
}
