/**
 * Where the admin console reads and writes settings. Server-only.
 *
 * - Local dev (`next dev`): website/.env.local. Next reloads it on save, so a
 *   change applies within a second, no restart.
 * - Deployed: the Netlify site's environment variables, through Netlify's API.
 *   A deployed function can't change its own environment, so this needs a
 *   Netlify personal access token (NETLIFY_AUTH_TOKEN) and the change applies
 *   on the next deploy, which the console can trigger.
 * - Deployed without a token: read-only. The page shows what the running site
 *   has and explains how to enable saving.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ADMIN_KEYS, type AdminEnvEntry, type AdminMode } from './keys';

export function storeMode(): { mode: AdminMode; target: string; readonlyReason?: string } {
  if (process.env.NODE_ENV === 'development') return { mode: 'local', target: '.env.local' };
  const site = siteId();
  if (process.env.NETLIFY_AUTH_TOKEN && site) {
    return { mode: 'netlify', target: process.env.SITE_NAME || site };
  }
  return {
    mode: 'readonly',
    target: process.env.SITE_NAME || 'this deployment',
    readonlyReason: !process.env.NETLIFY_AUTH_TOKEN
      ? 'Add NETLIFY_AUTH_TOKEN to the site environment to save from here.'
      : 'Set NETLIFY_SITE_ID to this site’s ID to save from here.',
  };
}

function siteId(): string | undefined {
  return process.env.NETLIFY_SITE_ID || process.env.SITE_ID || undefined;
}

// ---------------------------------------------------------------- .env.local

const envFile = () => path.join(process.cwd(), '.env.local');
const LINE = /^\s*(#\s*)?(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

function unquote(raw: string): string {
  const v = raw.trim();
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    return v.slice(1, -1).replace(/\\(["\\n])/g, (_, c) => (c === 'n' ? '\n' : c));
  }
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1);
  // Unquoted: an inline comment starts at " #".
  return v.replace(/\s+#.*$/, '');
}

function quote(value: string): string {
  return /^[^\s#"'`\\]*$/.test(value) ? value : `"${value.replace(/(["\\])/g, '\\$1')}"`;
}

async function readFileLines(): Promise<string[]> {
  try {
    return (await fs.readFile(envFile(), 'utf8')).split(/\r?\n/);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}

async function readLocal(): Promise<Record<string, AdminEnvEntry>> {
  const out: Record<string, AdminEnvEntry> = {};
  for (const line of await readFileLines()) {
    const m = LINE.exec(line);
    if (m && !m[1]) out[m[2]] = { value: unquote(m[3]) };
  }
  return out;
}

/**
 * Rewrites the named keys in place and keeps every other line - comments,
 * ordering, unmanaged variables - exactly as it was. A key with no active line
 * reuses its commented-out placeholder if there is one. Clearing a key leaves
 * an empty commented placeholder (`# KEY=`) where it was: the line stays put
 * for next time, but a key cleared because it leaked doesn't linger in a
 * comment.
 */
async function writeLocal(changes: Record<string, string>) {
  const lines = await readFileLines();
  const pending = new Map(Object.entries(changes));

  const activeAt = new Map<string, number>();
  const commentedAt = new Map<string, number>();
  lines.forEach((line, i) => {
    const m = LINE.exec(line);
    if (!m) return;
    const map = m[1] ? commentedAt : activeAt;
    if (!map.has(m[2])) map.set(m[2], i);
  });

  for (const [key, value] of pending) {
    const active = activeAt.get(key);
    if (value === '') {
      if (active !== undefined) lines[active] = `# ${key}=`;
      continue;
    }
    const at = active ?? commentedAt.get(key);
    const next = `${key}=${quote(value)}`;
    if (at !== undefined) lines[at] = next;
    else {
      while (lines.length && lines[lines.length - 1] === '') lines.pop();
      lines.push(next, '');
    }
  }

  const tmp = `${envFile()}.admin-tmp`;
  await fs.writeFile(tmp, lines.join('\n'), 'utf8');
  await fs.rename(tmp, envFile());
}

// ------------------------------------------------------------------ Netlify

const API = 'https://api.netlify.com/api/v1';
let accountCache: { site: string; account: string } | null = null;

async function netlify<T>(pathname: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API}${pathname}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${process.env.NETLIFY_AUTH_TOKEN}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new NetlifyError(res.status, detail.slice(0, 300));
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export class NetlifyError extends Error {
  constructor(
    public status: number,
    detail: string
  ) {
    super(`Netlify API ${status}${detail ? `: ${detail}` : ''}`);
  }
}

async function accountId(): Promise<string> {
  const site = siteId()!;
  if (accountCache?.site === site) return accountCache.account;
  const info = await netlify<{ account_id: string }>(`/sites/${encodeURIComponent(site)}`);
  accountCache = { site, account: info.account_id };
  return info.account_id;
}

interface NetlifyEnvVar {
  key: string;
  scopes?: string[];
  is_secret?: boolean;
  values?: { context: string; value?: string }[];
}

async function listNetlify(): Promise<NetlifyEnvVar[]> {
  const site = encodeURIComponent(siteId()!);
  return netlify<NetlifyEnvVar[]>(`/accounts/${await accountId()}/env?site_id=${site}`);
}

function productionValue(v: NetlifyEnvVar): string | undefined {
  const values = v.values ?? [];
  return (
    values.find((x) => x.context === 'production')?.value ??
    values.find((x) => x.context === 'all')?.value
  );
}

async function readNetlify(): Promise<Record<string, AdminEnvEntry>> {
  const out: Record<string, AdminEnvEntry> = {};
  for (const v of await listNetlify()) {
    const value = productionValue(v);
    if (v.is_secret && !value) out[v.key] = { value: '', hidden: true };
    else if (value !== undefined) out[v.key] = { value };
  }
  return out;
}

async function writeNetlify(changes: Record<string, string>) {
  const site = encodeURIComponent(siteId()!);
  const account = await accountId();
  const existing = new Map((await listNetlify()).map((v) => [v.key, v]));
  for (const [key, value] of Object.entries(changes)) {
    const current = existing.get(key);
    const url = `/accounts/${account}/env`;
    if (value === '') {
      if (current)
        await netlify(`${url}/${encodeURIComponent(key)}?site_id=${site}`, { method: 'DELETE' });
      continue;
    }
    const body = {
      key,
      scopes: current?.scopes?.length
        ? current.scopes
        : ['builds', 'functions', 'runtime', 'post-processing'],
      // One value for every deploy context: what the console shows is what runs.
      values: [{ context: 'all', value }],
      ...(current?.is_secret ? { is_secret: true } : {}),
    };
    if (current) {
      await netlify(`${url}/${encodeURIComponent(key)}?site_id=${site}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      });
    } else {
      await netlify(`${url}?site_id=${site}`, { method: 'POST', body: JSON.stringify([body]) });
    }
  }
}

export async function triggerRedeploy(): Promise<void> {
  await netlify(`/sites/${encodeURIComponent(siteId()!)}/builds`, { method: 'POST', body: '{}' });
}

// ------------------------------------------------------------------- public

export async function readValues(): Promise<Record<string, AdminEnvEntry>> {
  const { mode } = storeMode();
  let all: Record<string, AdminEnvEntry>;
  if (mode === 'local') all = await readLocal();
  else if (mode === 'netlify') all = await readNetlify();
  else {
    all = {};
    for (const k of ADMIN_KEYS) {
      const v = process.env[k.name];
      if (v) all[k.name] = { value: v };
    }
  }
  const out: Record<string, AdminEnvEntry> = {};
  for (const k of ADMIN_KEYS) if (all[k.name]) out[k.name] = all[k.name];
  return out;
}

export async function writeValues(changes: Record<string, string>): Promise<void> {
  const { mode } = storeMode();
  if (mode === 'local') return writeLocal(changes);
  if (mode === 'netlify') return writeNetlify(changes);
  throw new Error('read-only');
}
