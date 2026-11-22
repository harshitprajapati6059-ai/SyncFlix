/**
 * The settings the admin console (/admin) can read and rewrite.
 *
 * An allowlist on purpose: the console can only ever touch these names, so a
 * stolen session cannot plant arbitrary variables (NODE_OPTIONS and friends)
 * into the deployment. The admin's own credentials (ADMIN_PASSWORD,
 * NETLIFY_AUTH_TOKEN) are deliberately not here - changing those from the page
 * they protect is how you lock yourself out.
 *
 * Shared by the server routes and the client page, so it holds names and
 * descriptions only, never values.
 */

export type AdminKeyCheck = 'gemini' | 'supabase';

export interface AdminKey {
  name: string;
  label: string;
  hint: string;
  /** Shown in plain text when false (URLs, model names). */
  secret: boolean;
  /** Baked into the browser bundle at build time: only a redeploy applies it. */
  buildTime?: boolean;
  format?: 'url' | 'https-url';
  placeholder?: string;
  /** Position in the Gemini key relay (1 = primary). */
  relay?: number;
}

export interface AdminKeyGroup {
  id: string;
  title: string;
  /** Label for the section chips on narrow screens. */
  short?: string;
  blurb: string;
  check?: AdminKeyCheck;
  keys: AdminKey[];
}

export const ADMIN_KEY_GROUPS: AdminKeyGroup[] = [
  {
    id: 'ai',
    title: 'SyncFlix AI',
    short: 'AI',
    blurb: 'Google Gemini keys behind @ai and "Catch me up".',
    check: 'gemini',
    keys: [
      {
        name: 'GEMINI_API_KEY',
        label: 'Primary',
        hint: 'Free from aistudio.google.com/apikey.',
        secret: true,
        relay: 1,
        placeholder: 'AIza… or AQ.…',
      },
      ...[2, 3, 4, 5].map((n): AdminKey => ({
        name: `GEMINI_API_KEY_${n}`,
        label: `Backup ${n - 1}`,
        hint: 'Answers only while the keys above are out of quota.',
        secret: true,
        relay: n,
        placeholder: 'AIza… or AQ.…',
      })),
      {
        name: 'GEMINI_MODEL',
        label: 'Model',
        hint: 'Optional. Tried first; busy models fall back to gemini-flash-lite-latest.',
        secret: false,
        placeholder: 'gemini-flash-lite-latest',
      },
    ],
  },
  {
    id: 'supabase',
    title: 'Database',
    short: 'Database',
    blurb: 'Supabase powers rooms and realtime sync. Test before you save.',
    check: 'supabase',
    keys: [
      {
        name: 'NEXT_PUBLIC_SUPABASE_URL',
        label: 'Project URL',
        hint: 'https://<project-ref>.supabase.co',
        secret: false,
        buildTime: true,
        format: 'https-url',
        placeholder: 'https://xxxx.supabase.co',
      },
      {
        name: 'NEXT_PUBLIC_SUPABASE_ANON_KEY',
        label: 'Anon (public) key',
        hint: 'Project Settings → API → anon public.',
        secret: true,
        buildTime: true,
      },
    ],
  },
  {
    id: 'backup',
    title: 'Backup vault',
    short: 'Backup vault',
    blurb:
      'Kept only so you have them in one place. The app never reads these and they never reach the browser.',
    keys: [
      {
        name: 'SUPABASE_SERVICE_ROLE_KEY',
        label: 'Service role key',
        hint: 'Full database access. Never share it.',
        secret: true,
      },
      {
        name: 'SUPABASE_DB_PASSWORD',
        label: 'Database password',
        hint: 'Set when the project was created.',
        secret: true,
      },
      {
        name: 'DATABASE_URL',
        label: 'Connection string',
        hint: 'postgresql://… from Project Settings → Database.',
        secret: true,
      },
    ],
  },
  {
    id: 'turn',
    title: 'Call relay',
    short: 'Call relay',
    blurb: 'TURN servers let video calls connect over mobile data and strict networks.',
    keys: [
      {
        name: 'TURN_URL',
        label: 'TURN URL',
        hint: 'turn:host:3478 (comma-separate several).',
        secret: false,
      },
      { name: 'TURN_USERNAME', label: 'TURN username', hint: '', secret: true },
      { name: 'TURN_CREDENTIAL', label: 'TURN password', hint: '', secret: true },
      {
        name: 'CLOUDFLARE_TURN_KEY_ID',
        label: 'Cloudflare TURN key ID',
        hint: 'Optional. Preferred over the static relay when set.',
        secret: false,
      },
      {
        name: 'CLOUDFLARE_TURN_API_TOKEN',
        label: 'Cloudflare TURN API token',
        hint: '',
        secret: true,
      },
      {
        name: 'METERED_API_KEY',
        label: 'Metered API key',
        hint: 'Optional alternative relay.',
        secret: true,
      },
      {
        name: 'METERED_SUBDOMAIN',
        label: 'Metered subdomain',
        hint: 'Defaults to global.',
        secret: false,
      },
    ],
  },
];

export const ADMIN_KEYS: AdminKey[] = ADMIN_KEY_GROUPS.flatMap((g) => g.keys);
export const ADMIN_KEY_NAMES = new Set(ADMIN_KEYS.map((k) => k.name));
export const MAX_VALUE_LENGTH = 4096;

/** Why a value can't be stored, or null when it can. */
export function invalidValue(key: AdminKey, value: string): string | null {
  if (value.length > MAX_VALUE_LENGTH) return 'Too long.';
  // A line break would let a value write a second variable into .env.local.
  if (/[\r\n\0]/.test(value)) return 'Must be a single line.';
  if (value && key.format === 'https-url') {
    try {
      if (new URL(value).protocol !== 'https:') return 'Must start with https://';
    } catch {
      return 'Not a valid URL.';
    }
  }
  return null;
}

export type AdminMode = 'local' | 'netlify' | 'readonly';

export interface AdminSessionInfo {
  /** ADMIN_PASSWORD is set (and long enough). */
  enabled: boolean;
  authenticated: boolean;
  mode?: AdminMode;
  /** Shown next to the mode badge: the file path or the Netlify site name. */
  target?: string;
  /** Why the console is read-only, when it is. */
  readonlyReason?: string;
  /** Epoch ms the session cookie expires. */
  expiresAt?: number;
}

export type AdminKeyHealth = 'live' | 'standby' | 'cooling' | 'rejected';

export interface AdminAiStatus {
  model: string;
  keys: {
    slot: string;
    health: AdminKeyHealth;
    until?: number;
    reason?: 'quota-day' | 'quota-minute' | 'invalid';
    lastOkAt?: number;
    answered?: number;
  }[];
}

export interface AdminCheckResult {
  ok: boolean;
  message: string;
  /** Per-key results, for the Gemini relay. */
  keys?: { slot: string; ok: boolean; message: string }[];
}

export interface AdminEnvEntry {
  value: string;
  /** The host keeps the value write-only (Netlify "secret" variables). */
  hidden?: boolean;
}

export interface AdminEnvResponse {
  mode: AdminMode;
  values: Record<string, AdminEnvEntry>;
}

export type AdminAuditAction =
  | 'login'
  | 'login_failed'
  | 'login_locked'
  | 'logout'
  | 'view'
  | 'save'
  | 'test'
  | 'backup'
  | 'restore'
  | 'redeploy';

/** One line of the admin activity log, as the console receives it. */
export interface AdminAuditEntry {
  id: string;
  at: number;
  action: AdminAuditAction;
  ok: boolean;
  detail?: string;
  keys?: string[];
  ip: string;
  location?: string;
  browser: string;
  os: string;
  device: 'Desktop' | 'Phone' | 'Tablet' | 'Unknown';
  session?: string;
}

export interface AdminAuditResponse {
  entries: AdminAuditEntry[];
  more: boolean;
  /** The caller's own session tag, so the console can mark "this device". */
  session: string | null;
  storage: 'file' | 'netlify' | 'memory' | 'unknown';
  /** Why the shared store couldn't be used, when it couldn't. */
  storageProblem?: string | null;
  failedLast24h: number;
}
