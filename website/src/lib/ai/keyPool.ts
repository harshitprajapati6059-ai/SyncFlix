/**
 * SyncFlix AI's Gemini keys and the models it tries. Server-only.
 *
 * Up to five keys: GEMINI_API_KEY first, then GEMINI_API_KEY_2 .. _5 as
 * backups. Every request starts at the first key that is usable for the
 * model at hand, so the primary key answers whenever it can and a backup
 * answers only while it can't.
 *
 * Google's free-tier quotas are per project *and per model*, so health is
 * tracked per (key, model): a key that has used up its daily allowance on one
 * model may still answer on another.
 *
 * - 429 (out of quota): that key/model sits out until Google says it may try
 *   again. A daily quota resets at midnight Pacific; a per-minute one after the
 *   retry delay Google sends (a minute when it sends none).
 * - Key rejected (invalid, revoked, API not enabled): the key sits out for an
 *   hour on every model, so a fixed key comes back without a restart.
 *
 * State lives on globalThis so every route in this server process shares it.
 * On Netlify each function instance keeps its own: one instance learning a key
 * is out of quota costs the others a single wasted request each to learn it.
 */

export const AI_KEY_SLOTS = [
  'GEMINI_API_KEY',
  'GEMINI_API_KEY_2',
  'GEMINI_API_KEY_3',
  'GEMINI_API_KEY_4',
  'GEMINI_API_KEY_5',
] as const;
export type AiKeySlot = (typeof AI_KEY_SLOTS)[number];

/**
 * Models to try, in order. GEMINI_MODEL first when set. A busy model (503
 * "high demand", or simply hanging) or a retired one (404) hands over to the
 * next: the flagship flash model was seen hanging for 30s+ while the lite
 * ones answered in ~1.5s.
 */
const FALLBACK_MODELS = [
  'gemini-flash-lite-latest',
  'gemini-3.5-flash-lite',
  'gemini-flash-latest',
];
export function aiModels(): string[] {
  return [...new Set([process.env.GEMINI_MODEL, ...FALLBACK_MODELS].filter(Boolean))] as string[];
}

export interface PoolKey {
  slot: AiKeySlot;
  key: string;
}

export function poolKeys(): PoolKey[] {
  const out: PoolKey[] = [];
  const seen = new Set<string>();
  for (const slot of AI_KEY_SLOTS) {
    const key = process.env[slot]?.trim();
    if (key && !seen.has(key)) {
      seen.add(key);
      out.push({ slot, key });
    }
  }
  return out;
}

type Bench = { until: number; reason: 'quota-day' | 'quota-minute' | 'invalid' };
interface PoolState {
  /** `${key}|${model}` -> benched until, for quota. `${key}|*` for a rejected key. */
  bench: Map<string, Bench>;
  /** key -> epoch ms of its last successful answer. */
  lastOk: Map<string, number>;
  /** key -> answers since this process started. */
  answered: Map<string, number>;
}

const g = globalThis as typeof globalThis & { __syncflixAiPool?: PoolState };
const state: PoolState = (g.__syncflixAiPool ??= {
  bench: new Map(),
  lastOk: new Map(),
  answered: new Map(),
});

function benched(key: string, model: string, now = Date.now()): Bench | null {
  for (const id of [`${key}|*`, `${key}|${model}`]) {
    const b = state.bench.get(id);
    if (!b) continue;
    if (b.until > now) return b;
    state.bench.delete(id);
  }
  return null;
}

/** The keys worth trying for this model, primary first. */
export function usableKeys(model: string): PoolKey[] {
  const now = Date.now();
  return poolKeys().filter((k) => !benched(k.key, model, now));
}

export function markAnswered(key: string) {
  state.lastOk.set(key, Date.now());
  state.answered.set(key, (state.answered.get(key) ?? 0) + 1);
}

export function markRejected(key: string) {
  state.bench.set(`${key}|*`, { until: Date.now() + 60 * 60 * 1000, reason: 'invalid' });
}

/** Benches a key for one model after a 429, reading Google's error for how long. */
export function markOutOfQuota(key: string, model: string, errorBody: string): Bench {
  const bench = quotaBench(errorBody);
  state.bench.set(`${key}|${model}`, bench);
  return bench;
}

/** True for the 400/401/403 answers that mean the key itself is no good. */
export function isKeyRejection(status: number, errorBody: string): boolean {
  if (status === 401 || status === 403) return true;
  return status === 400 && /API_KEY_INVALID|API key not valid|API_KEY_/i.test(errorBody);
}

function quotaBench(errorBody: string): Bench {
  const now = Date.now();
  let details: { '@type'?: string; retryDelay?: string; violations?: { quotaId?: string }[] }[] =
    [];
  try {
    details =
      (JSON.parse(errorBody) as { error?: { details?: typeof details } }).error?.details ?? [];
  } catch {
    // Not JSON: fall through to the per-minute default.
  }
  const quotaIds = details.flatMap((d) => d.violations?.map((v) => v.quotaId ?? '') ?? []);
  if (quotaIds.some((id) => /PerDay/i.test(id))) {
    return { until: nextPacificMidnight(now), reason: 'quota-day' };
  }
  const delay = details.find((d) => d.retryDelay)?.retryDelay;
  const seconds = delay ? parseFloat(delay) : NaN;
  const wait = Number.isFinite(seconds) ? Math.min(Math.max(seconds, 5), 3600) * 1000 : 60_000;
  return { until: now + wait, reason: 'quota-minute' };
}

/** Google's daily quotas reset at midnight Pacific time. */
export function nextPacificMidnight(now: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    hourCycle: 'h23',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(now));
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const sinceMidnight = (n('hour') * 3600 + n('minute') * 60 + n('second')) * 1000;
  return now - sinceMidnight + 24 * 60 * 60 * 1000;
}

// ─── Admin view ──────────────────────────────────────────────────────────────

export type KeyHealth = 'live' | 'standby' | 'cooling' | 'rejected';

export interface KeyStatus {
  slot: AiKeySlot;
  health: KeyHealth;
  /** Epoch ms the key is usable again, while cooling or rejected. */
  until?: number;
  reason?: Bench['reason'];
  lastOkAt?: number;
  answered?: number;
}

/**
 * How each configured key stands for the first model, which is the one that
 * answers when nothing is wrong. "live" is the key the next question would go
 * to; this process only knows what it has seen itself.
 */
export function keyStatuses(): KeyStatus[] {
  const model = aiModels()[0];
  const now = Date.now();
  let liveTaken = false;
  return poolKeys().map(({ slot, key }) => {
    const b = benched(key, model, now);
    const base = {
      slot,
      lastOkAt: state.lastOk.get(key),
      answered: state.answered.get(key),
    };
    if (b)
      return {
        ...base,
        health: b.reason === 'invalid' ? 'rejected' : 'cooling',
        until: b.until,
        reason: b.reason,
      };
    if (!liveTaken) {
      liveTaken = true;
      return { ...base, health: 'live' };
    }
    return { ...base, health: 'standby' };
  });
}

/** Forget what was learned about every key, e.g. after the keys were edited. */
export function resetPool() {
  state.bench.clear();
}
