/**
 * Admin audit log: who did what in the admin console, from where. Server-only.
 *
 * Every sign-in (and failed attempt), sign-out, view of the keys, save, test,
 * backup, restore and redeploy is recorded with the time, IP address, rough
 * location (Netlify's geo headers, when deployed), browser, OS and device
 * type. Key *names* are logged for saves; values and passwords never are.
 *
 * Where it is kept:
 * - Local dev: website/.admin/audit.jsonl (git-ignored), one entry per line.
 * - Netlify: a Netlify Blobs store. Functions there have no lasting disk, and
 *   Blobs needs no setup or credentials inside a Netlify deploy.
 * - Anywhere else (or if Blobs can't load): this process's memory, so the
 *   console still shows recent activity, it just doesn't survive a restart.
 *
 * The newest MAX_ENTRIES are kept.
 */

import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ADMIN_COOKIE, clientIp } from './auth';
import type { AdminAuditAction, AdminAuditEntry } from './keys';

export type AuditAction = AdminAuditAction;
export type AuditEntry = AdminAuditEntry;

const MAX_ENTRIES = 1000;

// ─── Request facts ──────────────────────────────────────────────────────────

/** Short, stable id for a session cookie; never the cookie itself. */
export function sessionTag(request: Request): string | undefined {
  const raw = readCookie(request, ADMIN_COOKIE);
  return raw ? createHash('sha256').update(raw).digest('hex').slice(0, 10) : undefined;
}

export function sessionTagFor(cookieValue: string): string {
  return createHash('sha256').update(cookieValue).digest('hex').slice(0, 10);
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim() || null;
  }
  return null;
}

/** "Ahmedabad, Gujarat, IN" from Netlify's x-nf-geo header, when deployed. */
function location(request: Request): string | undefined {
  const geo = request.headers.get('x-nf-geo');
  if (geo) {
    try {
      const g = JSON.parse(Buffer.from(geo, 'base64').toString('utf8')) as {
        city?: string;
        subdivision?: { name?: string };
        country?: { code?: string; name?: string };
      };
      const parts = [g.city, g.subdivision?.name, g.country?.code].filter(Boolean);
      if (parts.length) return parts.join(', ');
    } catch {
      // Unreadable header: fall through.
    }
  }
  return request.headers.get('x-country') ?? undefined;
}

export function describeAgent(
  ua: string,
  hints: { platform?: string | null; mobile?: string | null } = {}
): Pick<AuditEntry, 'browser' | 'os' | 'device'> {
  const v = (re: RegExp) => re.exec(ua)?.[1]?.split('.')[0];
  let browser = 'Unknown browser';
  if (/Edg(e|A|iOS)?\//.test(ua)) browser = `Edge ${v(/Edg(?:e|A|iOS)?\/([\d.]+)/) ?? ''}`;
  else if (/OPR\/|Opera/.test(ua)) browser = `Opera ${v(/OPR\/([\d.]+)/) ?? ''}`;
  else if (/SamsungBrowser\//.test(ua))
    browser = `Samsung Internet ${v(/SamsungBrowser\/([\d.]+)/)}`;
  else if (/Firefox\/|FxiOS\//.test(ua)) browser = `Firefox ${v(/(?:Firefox|FxiOS)\/([\d.]+)/)}`;
  else if (/CriOS\//.test(ua)) browser = `Chrome ${v(/CriOS\/([\d.]+)/)}`;
  else if (/Chrome\//.test(ua)) browser = `Chrome ${v(/Chrome\/([\d.]+)/)}`;
  else if (/Safari\//.test(ua)) browser = `Safari ${v(/Version\/([\d.]+)/) ?? ''}`;
  else if (/curl|Wget|python|node|axios|Go-http/i.test(ua))
    browser = ua.split(/[\s/]/)[0] || 'Script';
  browser = browser.trim();

  const platform = hints.platform?.replace(/"/g, '');
  let os = 'Unknown OS';
  if (/iPhone|iPod/.test(ua)) os = `iOS ${v(/OS (\d+)_/) ?? ''}`;
  else if (/iPad/.test(ua)) os = `iPadOS ${v(/OS (\d+)_/) ?? ''}`;
  else if (/Android/.test(ua)) os = `Android ${v(/Android ([\d.]+)/) ?? ''}`;
  else if (/Windows NT/.test(ua)) os = 'Windows';
  else if (/CrOS/.test(ua)) os = 'ChromeOS';
  else if (/Mac OS X/.test(ua)) os = 'macOS';
  else if (/Linux/.test(ua)) os = 'Linux';
  else if (platform) os = platform;
  os = os.trim();

  let device: AuditEntry['device'] = 'Unknown';
  if (/iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) device = 'Tablet';
  else if (hints.mobile === '?1' || /Mobi|iPhone|iPod/.test(ua)) device = 'Phone';
  else if (ua) device = 'Desktop';
  // iPadOS 13+ claims to be a Mac; only touch support would tell, and the
  // server can't see that. It is reported as macOS / Desktop.
  return { browser, os, device };
}

// ─── Storage ────────────────────────────────────────────────────────────────

type Backend = {
  append(entry: AuditEntry): Promise<void>;
  list(): Promise<AuditEntry[]>;
};

const g = globalThis as typeof globalThis & { __syncflixAudit?: AuditEntry[] };
const memory: Backend = {
  async append(entry) {
    const list = (g.__syncflixAudit ??= []);
    list.push(entry);
    if (list.length > MAX_ENTRIES) list.splice(0, list.length - MAX_ENTRIES);
  },
  async list() {
    return [...(g.__syncflixAudit ?? [])].reverse();
  },
};

const fileBackend: Backend = {
  async append(entry) {
    const file = path.join(process.cwd(), '.admin', 'audit.jsonl');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.appendFile(file, `${JSON.stringify(entry)}\n`, 'utf8');
  },
  async list() {
    const file = path.join(process.cwd(), '.admin', 'audit.jsonl');
    let text = '';
    try {
      text = await fs.readFile(file, 'utf8');
    } catch {
      return [];
    }
    const lines = text.split('\n').filter(Boolean);
    if (lines.length > MAX_ENTRIES * 1.5) {
      // Trim the file back so it can't grow without bound.
      const kept = lines.slice(-MAX_ENTRIES);
      await fs.writeFile(file, `${kept.join('\n')}\n`, 'utf8').catch(() => {});
    }
    const out: AuditEntry[] = [];
    for (const line of lines.slice(-MAX_ENTRIES)) {
      try {
        out.push(JSON.parse(line) as AuditEntry);
      } catch {
        // A torn line from a crash: skip it.
      }
    }
    return out.reverse();
  },
};

/**
 * Every storage call gets a deadline. Logging must never hold up the action it
 * describes: a Blobs call that hung once made sign-in itself time out (504)
 * on Netlify. Past the deadline the entry goes to memory instead.
 */
const STORE_TIMEOUT_MS = 3000;

function withTimeout<T>(work: Promise<T>, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(
      () => reject(new Error(`${what} took longer than ${STORE_TIMEOUT_MS / 1000}s`)),
      STORE_TIMEOUT_MS
    );
    work.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

/** Why the shared store isn't being used, for the console to show. */
let storageProblem: string | null = null;
/** After a failure, skip the shared store for a while instead of paying the timeout on every call. */
let degradedUntil = 0;
const DEGRADED_MS = 60_000;
function noteProblem(e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  storageProblem = msg.slice(0, 200);
  degradedUntil = Date.now() + DEGRADED_MS;
}

async function blobsBackend(): Promise<Backend | null> {
  try {
    const { getStore } = await withTimeout(import('@netlify/blobs'), 'Loading Netlify Blobs');
    let store: ReturnType<typeof getStore>;
    try {
      store = getStore({ name: 'syncflix-admin-audit', consistency: 'strong' });
    } catch {
      // Strong reads need an endpoint some runtimes don't expose; eventual
      // consistency still works, a new entry just shows up a little later.
      store = getStore('syncflix-admin-audit');
    }
    const KEY = 'entries';
    const read = async () =>
      ((await withTimeout(store.get(KEY, { type: 'json' }), 'Reading the log')) as
        AuditEntry[] | null) ?? [];
    return {
      async append(entry) {
        const list = await read();
        list.push(entry);
        await withTimeout(store.setJSON(KEY, list.slice(-MAX_ENTRIES)), 'Writing the log');
        storageProblem = null;
      },
      async list() {
        const list = (await read()).reverse();
        storageProblem = null;
        return list;
      },
    };
  } catch (e) {
    noteProblem(e);
    console.warn('[admin] audit: Netlify Blobs unavailable, keeping the log in memory', e);
    return null;
  }
}

let backendPromise: Promise<Backend> | null = null;
function backend(): Promise<Backend> {
  if (degradedUntil > Date.now()) return Promise.resolve(memory);
  if (!backendPromise) {
    backendPromise = (async () => {
      if (process.env.NODE_ENV === 'development') return fileBackend;
      if (onNetlify()) {
        const blobs = await blobsBackend();
        // Couldn't load: try again after the degraded window rather than never.
        if (!blobs) backendPromise = null;
        return blobs ?? memory;
      }
      return memory;
    })();
  }
  return backendPromise;
}

function onNetlify(): boolean {
  return !!(process.env.NETLIFY || process.env.NETLIFY_BLOBS_CONTEXT || process.env.SITE_ID);
}

export function auditStorage(): {
  storage: 'file' | 'netlify' | 'memory';
  problem: string | null;
} {
  if (process.env.NODE_ENV === 'development') return { storage: 'file', problem: null };
  if (onNetlify() && !storageProblem) return { storage: 'netlify', problem: null };
  return { storage: 'memory', problem: storageProblem };
}

// ─── Public ─────────────────────────────────────────────────────────────────

const recentlyLogged = new Map<string, number>();

export async function recordAudit(
  request: Request,
  action: AuditAction,
  extra: {
    ok?: boolean;
    detail?: string;
    keys?: string[];
    session?: string;
    /** Skip this entry if the same session logged the same action this recently. */
    dedupeMs?: number;
  } = {}
): Promise<void> {
  const entry: AuditEntry = {
    id: `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`,
    at: Date.now(),
    action,
    ok: extra.ok ?? true,
    ...(extra.detail ? { detail: extra.detail.slice(0, 200) } : {}),
    ...(extra.keys?.length ? { keys: extra.keys.slice(0, 20) } : {}),
    ip: clientIp(request),
    ...(location(request) ? { location: location(request) } : {}),
    ...describeAgent(request.headers.get('user-agent') ?? '', {
      platform: request.headers.get('sec-ch-ua-platform'),
      mobile: request.headers.get('sec-ch-ua-mobile'),
    }),
    session: extra.session ?? sessionTag(request),
  };
  try {
    if (extra.dedupeMs && entry.session) {
      // Synchronous first, so two requests landing together can't both pass.
      const tag = `${action}|${entry.session}`;
      const seen = recentlyLogged.get(tag);
      if (seen && entry.at - seen < extra.dedupeMs) return;
      recentlyLogged.set(tag, entry.at);
      if (recentlyLogged.size > 500) recentlyLogged.clear();
      const recent = (await listAudit()).find(
        (e) => e.action === action && e.session === entry.session
      );
      if (recent && recent.at !== entry.at && entry.at - recent.at < extra.dedupeMs) return;
    }
    await (await backend()).append(entry);
  } catch (e) {
    // Never let logging break the action it describes.
    noteProblem(e);
    console.error('[admin] audit write failed', e);
    await memory.append(entry);
  }
}

export async function listAudit(): Promise<AuditEntry[]> {
  try {
    const stored = await (await backend()).list();
    // Anything that only made it to memory (a write that timed out) still shows.
    const extra = (await memory.list()).filter((m) => !stored.some((s) => s.id === m.id));
    return extra.length ? [...extra, ...stored].sort((a, b) => b.at - a.at) : stored;
  } catch (e) {
    noteProblem(e);
    console.error('[admin] audit read failed', e);
    return memory.list();
  }
}
