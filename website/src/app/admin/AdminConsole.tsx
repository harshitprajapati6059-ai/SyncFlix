'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  FlaskConical,
  Info,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  MoreHorizontal,
  Pencil,
  Plus,
  Rocket,
  Trash2,
  TriangleAlert,
  Upload,
  LogIn,
  Monitor,
  Save,
  ShieldAlert,
  ShieldX,
  Smartphone,
  Tablet,
  History,
  Globe,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import SyncLogo from '@/components/ui/SyncLogo';
import {
  ADMIN_KEY_GROUPS,
  ADMIN_KEYS,
  invalidValue,
  type AdminAiStatus,
  type AdminCheckResult,
  type AdminEnvEntry,
  type AdminEnvResponse,
  type AdminKey,
  type AdminKeyCheck,
  type AdminKeyGroup,
  type AdminSessionInfo,
  type AdminAuditEntry,
  type AdminAuditResponse,
} from '@/lib/admin/keys';
import './admin.css';

async function api<T>(path: string, init?: RequestInit): Promise<{ status: number; data: T }> {
  const res = await fetch(`/api/admin/${path}`, {
    ...init,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, data };
}

const keyByName = new Map(ADMIN_KEYS.map((k) => [k.name, k]));
const RELAY = ADMIN_KEYS.filter((k) => k.relay).sort((a, b) => a.relay! - b.relay!);
const RELAY_NAMES = RELAY.map((k) => k.name);

/** Sections in the rail and chips: the key groups, then the activity log. */
const NAV = [
  ...ADMIN_KEY_GROUPS.map((g) => ({ id: g.id, title: g.title, short: g.short ?? g.title })),
  { id: 'activity', title: 'Activity', short: 'Activity' },
];

/** Enough of a key to tell two apart, never enough to use it. */
function fingerprint(v: string): string {
  return v.length > 12 ? `${v.slice(0, 4)} ···· ${v.slice(-4)}` : '····';
}

function clockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function ago(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return `${h} h ago`;
}

function useNow(intervalMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export default function AdminConsole() {
  const [session, setSession] = useState<AdminSessionInfo | null>(null);

  const refresh = useCallback(async () => {
    try {
      const { data } = await api<AdminSessionInfo>('session');
      setSession(data);
    } catch {
      setSession({ enabled: true, authenticated: false });
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return (
    <div className="adm">
      {!session ? (
        <div className="adm-center">
          <Loader2 className="adm-spin" size={22} color="var(--ink-3)" />
        </div>
      ) : !session.enabled ? (
        <Disabled />
      ) : !session.authenticated ? (
        <SignIn onSignedIn={refresh} />
      ) : (
        <Settings session={session} onSignedOut={refresh} />
      )}
    </div>
  );
}

// ─── Sign-in and off screens ────────────────────────────────────────────────

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="adm-center">
      <div className="adm-center-brand">
        <SyncLogo size={28} />
        <span className="adm-brand-name" style={{ fontSize: 17 }}>
          SyncFlix
        </span>
        <span className="adm-target">
          <b>ADMIN</b>
        </span>
      </div>
      <div className="adm-card">{children}</div>
    </div>
  );
}

function Disabled() {
  return (
    <Centered>
      <h1 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Lock size={16} color="var(--ink-3)" /> The admin console is off
      </h1>
      <p className="adm-lede" style={{ marginBottom: 0 }}>
        Turn it on by setting <code style={{ color: 'var(--ink)' }}>ADMIN_PASSWORD</code> (8 or more
        characters) in <code style={{ color: 'var(--ink)' }}>website/.env.local</code> for local
        use, or in Netlify’s environment variables for the live site, then restart or redeploy.
      </p>
    </Centered>
  );
}

function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lockedUntil, setLockedUntil] = useState(0);
  const now = useNow(1000);
  const lockLeft = Math.max(0, Math.ceil((lockedUntil - now) / 1000));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || busy || lockLeft) return;
    setBusy(true);
    setError(null);
    try {
      const { status, data } = await api<{ error?: string; retryAfter?: number }>('session', {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      if (status === 200) {
        setPassword('');
        onSignedIn();
        return;
      }
      if (data.error === 'locked' && data.retryAfter) {
        setLockedUntil(Date.now() + data.retryAfter * 1000);
        setError('Too many wrong attempts.');
      } else {
        setError(data.error === 'wrong_password' ? 'Wrong password.' : 'Could not sign in.');
      }
    } catch {
      setError('Could not reach the server.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Centered>
      <form onSubmit={submit}>
        <h1>Sign in</h1>
        <p className="adm-lede">Enter the admin password.</p>
        <label htmlFor="admin-password" className="sr-only">
          Admin password
        </label>
        <div className="adm-control">
          <input
            id="admin-password"
            type={show ? 'text' : 'password'}
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password"
          />
          <button
            type="button"
            className="adm-icon-btn"
            onClick={() => setShow((s) => !s)}
            aria-label={show ? 'Hide password' : 'Show password'}
          >
            {show ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        </div>
        {error && (
          <p role="alert" className="adm-hint error" style={{ fontSize: 13 }}>
            {error}
            {lockLeft > 0 &&
              ` Try again in ${Math.floor(lockLeft / 60)}:${String(lockLeft % 60).padStart(2, '0')}.`}
          </p>
        )}
        <button
          type="submit"
          className="adm-btn adm-btn-primary"
          style={{ width: '100%', height: 42, marginTop: 20 }}
          disabled={!password || busy || lockLeft > 0}
        >
          {busy ? <Loader2 size={15} className="adm-spin" /> : <KeyRound size={15} />}
          Sign in
        </button>
      </form>
    </Centered>
  );
}

// ─── Settings ───────────────────────────────────────────────────────────────

interface Ctx {
  saved: Record<string, AdminEnvEntry>;
  valueOf: (name: string) => string;
  setValue: (name: string, value: string) => void;
  changes: Record<string, string>;
  errors: Record<string, string>;
  readonly: boolean;
  mode: AdminSessionInfo['mode'];
}

function Settings({
  session,
  onSignedOut,
}: {
  session: AdminSessionInfo;
  onSignedOut: () => void;
}) {
  const [saved, setSaved] = useState<Record<string, AdminEnvEntry> | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [needsDeploy, setNeedsDeploy] = useState(false);
  const [deploying, setDeploying] = useState(false);
  const [aiStatus, setAiStatus] = useState<AdminAiStatus | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [active, setActive] = useState(NAV[0].id);
  const [audit, setAudit] = useState<AdminAuditResponse | null>(null);
  const [auditMore, setAuditMore] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const readonly = session.mode === 'readonly';
  const now = useNow(30_000);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const { status, data } = await api<AdminEnvResponse & { message?: string }>('env');
      if (status === 401) return onSignedOut();
      if (status !== 200) throw new Error(data.message || 'Could not load settings.');
      setSaved(data.values);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Could not load settings.');
    }
  }, [onSignedOut]);

  const loadStatus = useCallback(async () => {
    try {
      const { status, data } = await api<AdminAiStatus>('ai-status');
      if (status === 200) setAiStatus(data);
    } catch {
      // The relay just shows no live state.
    }
  }, []);

  const loadAudit = useCallback(async () => {
    try {
      const { status, data } = await api<AdminAuditResponse>('audit?limit=50');
      if (status === 200) setAudit(data);
    } catch {
      // The log just stays as it was.
    }
  }, []);

  const loadMoreAudit = async () => {
    const last = audit?.entries[audit.entries.length - 1];
    if (!last) return;
    setAuditMore(true);
    try {
      const { status, data } = await api<AdminAuditResponse>(`audit?limit=50&before=${last.at}`);
      if (status === 200)
        setAudit((a) => (a ? { ...data, entries: [...a.entries, ...data.entries] } : data));
    } finally {
      setAuditMore(false);
    }
  };

  /** Records an action that happens only in the browser, then refreshes the log. */
  const logAction = useCallback(
    (action: 'backup' | 'restore', keys?: string[]) => {
      void api('audit', { method: 'POST', body: JSON.stringify({ action, keys }) }).then(loadAudit);
    },
    [loadAudit]
  );

  useEffect(() => {
    // Keys first: loading them is itself logged, and the log should show it.
    load().then(loadAudit);
    loadStatus();
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') loadStatus();
    }, 30_000);
    return () => clearInterval(t);
  }, [load, loadStatus, loadAudit]);

  // Section tracking for the rail and chips.
  useEffect(() => {
    if (!saved) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const en of entries) if (en.isIntersecting) setActive(en.target.id.slice(4));
      },
      { rootMargin: '-45% 0px -50% 0px' }
    );
    NAV.forEach((g) => {
      const el = document.getElementById(`sec-${g.id}`);
      if (el) io.observe(el);
    });
    return () => io.disconnect();
  }, [saved]);

  useEffect(() => {
    document
      .querySelector(`.adm-chip[data-id="${active}"]`)
      ?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [active]);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (!(e.target as Element).closest('.adm-more')) setMenuOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setMenuOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [menuOpen]);

  const changes = useMemo(() => {
    const out: Record<string, string> = {};
    if (!saved) return out;
    for (const [name, value] of Object.entries(draft)) {
      if (value.trim() !== (saved[name]?.value ?? '')) out[name] = value.trim();
    }
    return out;
  }, [draft, saved]);
  const changeCount = Object.keys(changes).length;

  useEffect(() => {
    if (!changeCount) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changeCount]);

  const valueOf = useCallback(
    (name: string) => draft[name] ?? saved?.[name]?.value ?? '',
    [draft, saved]
  );

  const setValue = useCallback((name: string, value: string) => {
    setDraft((d) => ({ ...d, [name]: value }));
    setErrors((e) => {
      if (!e[name]) return e;
      const next = { ...e };
      delete next[name];
      return next;
    });
  }, []);

  const save = async () => {
    const local: Record<string, string> = {};
    for (const [name, value] of Object.entries(changes)) {
      const problem = invalidValue(keyByName.get(name)!, value);
      if (problem) local[name] = problem;
    }
    if (Object.keys(local).length) return setErrors(local);

    const cleared = Object.keys(changes).filter(
      (k) => changes[k] === '' && !RELAY_NAMES.includes(k)
    );
    if (
      cleared.length &&
      !window.confirm(`Remove ${cleared.join(', ')}? The app will stop using it.`)
    )
      return;

    setSaving(true);
    try {
      const { status, data } = await api<{ errors?: Record<string, string>; message?: string }>(
        'env',
        { method: 'PUT', body: JSON.stringify({ changes }) }
      );
      if (status === 401) return onSignedOut();
      if (status === 422 && data.errors) return setErrors(data.errors);
      if (status !== 200) throw new Error(data.message || 'Saving failed.');
      setSaved((s) => {
        const next = { ...(s ?? {}) };
        for (const [k, v] of Object.entries(changes)) {
          if (v) next[k] = { value: v };
          else delete next[k];
        }
        return next;
      });
      setDraft({});
      if (session.mode === 'netlify') {
        setNeedsDeploy(true);
        toast.success('Saved to Netlify. Redeploy to put it live.');
      } else {
        toast.success('Saved to .env.local. The dev server picks it up automatically.');
      }
      // Give the dev server a moment to reload the env, then refresh key health.
      setTimeout(loadStatus, 1500);
      loadAudit();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Saving failed.');
    } finally {
      setSaving(false);
    }
  };

  const redeploy = async () => {
    setDeploying(true);
    try {
      const { status, data } = await api<{ message?: string }>('redeploy', {
        method: 'POST',
        body: '{}',
      });
      if (status !== 200) throw new Error(data.message || 'Could not start the deploy.');
      setNeedsDeploy(false);
      toast.success('Deploy started. It is live in a few minutes.');
      loadAudit();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not start the deploy.');
    } finally {
      setDeploying(false);
    }
  };

  const signOut = async () => {
    setMenuOpen(false);
    await api('session', { method: 'DELETE', body: '{}' }).catch(() => {});
    onSignedOut();
  };

  const downloadBackup = () => {
    setMenuOpen(false);
    if (!saved) return;
    const lines = [
      `# SyncFlix keys backup, ${new Date().toISOString()}`,
      `# Source: ${session.mode === 'local' ? '.env.local' : `Netlify (${session.target})`}`,
      '# Keep this file private. Restore it from the admin console or paste into .env.local.',
      '',
    ];
    const hidden: string[] = [];
    for (const group of ADMIN_KEY_GROUPS) {
      const present = group.keys.filter((k) => saved[k.name]);
      if (!present.length) continue;
      lines.push(`# ${group.title}`);
      for (const k of present) {
        const entry = saved[k.name];
        if (entry.hidden) hidden.push(k.name);
        else lines.push(`${k.name}=${entry.value}`);
      }
      lines.push('');
    }
    const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `syncflix-keys-${new Date().toISOString().slice(0, 10)}.env`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    logAction(
      'backup',
      ADMIN_KEYS.filter((k) => saved[k.name] && !saved[k.name].hidden).map((k) => k.name)
    );
    if (hidden.length)
      toast.warning(`Not included (Netlify keeps them write-only): ${hidden.join(', ')}`);
  };

  const restoreBackup = async (file: File) => {
    const text = await file.text();
    const found: Record<string, string> = {};
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
      if (!m || !keyByName.has(m[1])) continue;
      let v = m[2].trim();
      if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1);
      found[m[1]] = v;
    }
    const n = Object.keys(found).length;
    if (!n) return toast.error('No SyncFlix keys found in that file.');
    setDraft((d) => ({ ...d, ...found }));
    toast.success(`Loaded ${n} key${n === 1 ? '' : 's'}. Review them, then Save.`);
    logAction('restore', Object.keys(found));
  };

  const ctx: Ctx | null = saved
    ? { saved, valueOf, setValue, changes, errors, readonly, mode: session.mode }
    : null;

  const sessionLeft = session.expiresAt ? Math.max(0, session.expiresAt - now) : null;
  const groupById = new Map(ADMIN_KEY_GROUPS.map((g) => [g.id, g]));
  const lightsFor = (id: string) => {
    const g = groupById.get(id);
    if (g) return <GroupLights group={g} valueOf={valueOf} ai={aiStatus} />;
    const failed = audit?.failedLast24h ?? 0;
    return failed ? (
      <span className="adm-count bad" title={`${failed} failed sign-ins in the last 24 hours`}>
        {failed}
      </span>
    ) : null;
  };

  return (
    <>
      <header className="adm-top">
        <div className="adm-brand">
          <SyncLogo size={22} />
          <span className="adm-brand-name">Admin</span>
          <span
            className={`adm-target ${readonly ? 'readonly' : ''}`}
            title={session.mode === 'local' ? 'Saves go to website/.env.local' : session.target}
          >
            <b>
              {session.mode === 'local'
                ? 'LOCAL'
                : session.mode === 'netlify'
                  ? 'NETLIFY'
                  : 'READ-ONLY'}
            </b>
            <span>{session.target}</span>
          </span>
        </div>
        <div className="adm-actions">
          <button className="adm-ghost" onClick={downloadBackup} disabled={!saved}>
            <Download size={15} /> Backup
          </button>
          {!readonly && (
            <button className="adm-ghost" onClick={() => fileRef.current?.click()}>
              <Upload size={15} /> Restore
            </button>
          )}
          <button className="adm-ghost" onClick={signOut}>
            <LogOut size={15} /> Sign out
          </button>
          <div className="adm-more">
            <button
              className="adm-ghost"
              aria-label="More"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((o) => !o)}
            >
              <MoreHorizontal size={18} />
            </button>
            {menuOpen && (
              <div className="adm-menu" role="menu">
                <button
                  className="adm-ghost"
                  role="menuitem"
                  onClick={downloadBackup}
                  disabled={!saved}
                >
                  <Download size={15} /> Download backup
                </button>
                {!readonly && (
                  <button
                    className="adm-ghost"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      fileRef.current?.click();
                    }}
                  >
                    <Upload size={15} /> Restore from file
                  </button>
                )}
                <button className="adm-ghost" role="menuitem" onClick={signOut}>
                  <LogOut size={15} /> Sign out
                </button>
              </div>
            )}
          </div>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept=".env,.txt,text/plain"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) restoreBackup(f);
            e.target.value = '';
          }}
        />
      </header>

      <nav className="adm-chips" aria-label="Sections">
        {NAV.map((g) => (
          <a
            key={g.id}
            data-id={g.id}
            href={`#sec-${g.id}`}
            className={`adm-chip ${active === g.id ? 'active' : ''}`}
          >
            {g.short} {lightsFor(g.id)}
          </a>
        ))}
      </nav>

      <div className="adm-layout">
        <aside className="adm-rail">
          <p className="adm-rail-label">Settings</p>
          <nav aria-label="Sections">
            {NAV.map((g) => (
              <a key={g.id} href={`#sec-${g.id}`} className={active === g.id ? 'active' : ''}>
                {g.title} {lightsFor(g.id)}
              </a>
            ))}
          </nav>
          {sessionLeft !== null && (
            <div className="adm-session">
              Signed in · session ends in{' '}
              <span className="mono">
                {Math.floor(sessionLeft / 3_600_000)}:
                {String(Math.floor((sessionLeft % 3_600_000) / 60_000)).padStart(2, '0')}
              </span>
            </div>
          )}
        </aside>

        <main>
          <h1>API keys &amp; settings</h1>
          <p className="adm-lede">
            {session.mode === 'local' ? (
              <>
                Changes are written to <code>website/.env.local</code> on this computer and apply
                within a second.
              </>
            ) : session.mode === 'netlify' ? (
              `Changes are saved to the Netlify site ${session.target} and go live on the next deploy.`
            ) : (
              'Showing the values this deployment is running with.'
            )}
          </p>

          <div className="adm-stack">
            {!!audit?.failedLast24h && (
              <div className="adm-notice error" role="alert">
                <ShieldAlert size={16} />
                <div className="grow">
                  {audit.failedLast24h} failed sign-in attempt
                  {audit.failedLast24h === 1 ? '' : 's'} in the last 24 hours. If that wasn’t you,
                  change <code>ADMIN_PASSWORD</code>; that also signs out every session.
                </div>
                <a className="adm-btn adm-btn-quiet" href="#sec-activity">
                  Review
                </a>
              </div>
            )}
            {readonly && (
              <div className="adm-notice">
                <TriangleAlert size={16} />
                <div className="grow">
                  Read-only. {session.readonlyReason} Create the token under Netlify → User settings
                  → Applications → Personal access tokens.
                </div>
              </div>
            )}
            {needsDeploy && (
              <div className="adm-notice info" role="status">
                <Rocket size={16} />
                <div className="grow">
                  Saved. The live site keeps the old values until it redeploys.
                </div>
                <button className="adm-btn adm-btn-primary" onClick={redeploy} disabled={deploying}>
                  {deploying ? <Loader2 size={15} className="adm-spin" /> : <Rocket size={15} />}
                  Redeploy now
                </button>
              </div>
            )}
            {loadError && (
              <div className="adm-notice error" role="alert">
                <XCircle size={16} />
                <div className="grow">{loadError}</div>
                <button className="adm-btn adm-btn-quiet" onClick={load}>
                  Retry
                </button>
              </div>
            )}

            {!ctx && !loadError ? (
              <div style={{ padding: '64px 0', display: 'grid', placeItems: 'center' }}>
                <Loader2 className="adm-spin" size={22} color="var(--ink-3)" />
              </div>
            ) : (
              ctx &&
              ADMIN_KEY_GROUPS.map((group) =>
                group.id === 'ai' ? (
                  <AiPanel
                    key={group.id}
                    group={group}
                    ctx={ctx}
                    status={aiStatus}
                    now={now}
                    onTested={() => {
                      loadStatus();
                      loadAudit();
                    }}
                  />
                ) : (
                  <GroupPanel key={group.id} group={group} ctx={ctx} onTested={loadAudit} />
                )
              )
            )}

            {ctx && (
              <ActivityPanel
                audit={audit}
                now={now}
                loadingMore={auditMore}
                onMore={loadMoreAudit}
                onRefresh={loadAudit}
              />
            )}
          </div>
        </main>
      </div>

      {changeCount > 0 && (
        <div className="adm-savebar">
          <div className="grow">
            <b>
              {changeCount} {changeCount === 1 ? 'change' : 'changes'}
            </b>{' '}
            <span>
              · {session.mode === 'netlify' ? 'saved to Netlify' : 'written to .env.local'}
            </span>
          </div>
          <button
            className="adm-ghost"
            onClick={() => {
              setDraft({});
              setErrors({});
            }}
            disabled={saving}
          >
            Discard
          </button>
          <button className="adm-btn adm-btn-primary" onClick={save} disabled={saving}>
            {saving ? <Loader2 size={14} className="adm-spin" /> : <Check size={14} />}
            Save
          </button>
        </div>
      )}
    </>
  );
}

function GroupLights({
  group,
  valueOf,
  ai,
}: {
  group: AdminKeyGroup;
  valueOf: (name: string) => string;
  ai: AdminAiStatus | null;
}) {
  if (group.id === 'ai') {
    const set = RELAY.filter((k) => valueOf(k.name));
    const health = new Map(ai?.keys.map((k) => [k.slot, k.health]));
    return (
      <span className="adm-lights" aria-hidden>
        {(set.length ? set : RELAY.slice(0, 1)).map((k) => {
          const h = health.get(k.name);
          const cls = !valueOf(k.name)
            ? ''
            : h === 'cooling'
              ? 'wait'
              : h === 'rejected'
                ? 'fault'
                : 'on';
          return <i key={k.name} className={cls} />;
        })}
      </span>
    );
  }
  return (
    <span className="adm-lights" aria-hidden>
      {group.keys.map((k) => (
        <i key={k.name} className={valueOf(k.name) ? 'on' : ''} />
      ))}
    </span>
  );
}

// ─── Generic group ──────────────────────────────────────────────────────────

function useCheck(group: AdminKeyGroup, changes: Record<string, string>) {
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<AdminCheckResult | null>(null);
  const run = async (check: AdminKeyCheck) => {
    setChecking(true);
    setResult(null);
    const values: Record<string, string> = {};
    for (const k of group.keys) if (k.name in changes) values[k.name] = changes[k.name];
    try {
      const { status, data } = await api<AdminCheckResult>('check', {
        method: 'POST',
        body: JSON.stringify({ check, values }),
      });
      setResult(status === 200 ? data : { ok: false, message: 'The test could not run.' });
    } catch {
      setResult({ ok: false, message: 'Could not reach the server.' });
    } finally {
      setChecking(false);
    }
  };
  return { checking, result, run };
}

function PanelHead({
  group,
  checking,
  onCheck,
  checkLabel,
  icon,
}: {
  group: AdminKeyGroup;
  checking?: boolean;
  onCheck?: () => void;
  checkLabel?: string;
  icon?: React.ReactNode;
}) {
  return (
    <div className="adm-panel-head">
      <div className="grow">
        <h2 className="adm-panel-title" id={`title-${group.id}`}>
          {icon}
          {group.title}
        </h2>
        <p className="adm-panel-sub">{group.blurb}</p>
      </div>
      {onCheck && (
        <button className="adm-btn adm-btn-quiet" onClick={onCheck} disabled={checking}>
          {checking ? <Loader2 size={14} className="adm-spin" /> : <FlaskConical size={14} />}
          {checking ? 'Testing…' : checkLabel}
        </button>
      )}
    </div>
  );
}

function GroupPanel({
  group,
  ctx,
  onTested,
}: {
  group: AdminKeyGroup;
  ctx: Ctx;
  onTested: () => void;
}) {
  const { checking, result, run } = useCheck(group, ctx.changes);
  const wide = group.keys.length > 2;
  return (
    <section className="adm-panel" id={`sec-${group.id}`} aria-labelledby={`title-${group.id}`}>
      <PanelHead
        group={group}
        checking={checking}
        onCheck={group.check ? () => run(group.check!).then(onTested) : undefined}
        checkLabel="Test connection"
        icon={group.id === 'backup' ? <Lock size={15} /> : undefined}
      />
      <div className="adm-panel-body">
        {result && <ResultLine result={result} />}
        <div
          className={wide ? 'adm-grid-2' : undefined}
          style={wide ? undefined : { display: 'grid', gap: 20 }}
        >
          {group.keys.map((k, i) => (
            <div key={k.name} className={wide && (i === 0 || k.format) ? 'span' : undefined}>
              <KeyField def={k} ctx={ctx} />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function ResultLine({ result }: { result: { ok: boolean; message: string } }) {
  return (
    <div className={`adm-result ${result.ok ? 'ok' : 'bad'}`} role="status">
      {result.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
      <span>{result.message}</span>
    </div>
  );
}

function KeyField({ def, ctx }: { def: AdminKey; ctx: Ctx }) {
  const value = ctx.valueOf(def.name);
  const hidden = !!ctx.saved[def.name]?.hidden && !(def.name in ctx.changes);
  const error = ctx.errors[def.name];
  const id = `key-${def.name}`;
  return (
    <div>
      <div className="adm-field-label">
        <label htmlFor={id}>{def.label}</label>
        <code>{def.name}</code>
        {def.name in ctx.changes && <span className="adm-flag edited">Edited</span>}
        {def.buildTime && ctx.mode === 'netlify' && (
          <span className="adm-flag deploy">Needs redeploy</span>
        )}
      </div>
      <SecretInput
        id={id}
        def={def}
        value={value}
        onChange={(v) => ctx.setValue(def.name, v)}
        readonly={ctx.readonly}
        invalid={!!error}
        placeholder={hidden ? 'Set (write-only on Netlify)' : def.placeholder || 'Not set'}
        describedBy={def.hint || error ? `${id}-hint` : undefined}
      />
      {(error || def.hint) && (
        <p id={`${id}-hint`} className={`adm-hint ${error ? 'error' : ''}`}>
          {error || def.hint}
        </p>
      )}
    </div>
  );
}

function SecretInput({
  id,
  def,
  value,
  onChange,
  readonly,
  invalid,
  placeholder,
  describedBy,
  onRemove,
  autoFocus,
}: {
  id: string;
  def: AdminKey;
  value: string;
  onChange: (v: string) => void;
  readonly: boolean;
  invalid?: boolean;
  placeholder?: string;
  describedBy?: string;
  onRemove?: () => void;
  autoFocus?: boolean;
}) {
  const [reveal, setReveal] = useState(!def.secret);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      toast.error('Copy was blocked by the browser.');
    }
  };
  return (
    <div className={`adm-control ${invalid ? 'invalid' : ''}`}>
      <input
        id={id}
        type={reveal ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        readOnly={readonly}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        autoFocus={autoFocus}
        data-1p-ignore
        data-lpignore="true"
        aria-invalid={invalid}
        aria-describedby={describedBy}
      />
      {def.secret && (
        <button
          type="button"
          className="adm-icon-btn"
          onClick={() => setReveal((r) => !r)}
          aria-label={reveal ? `Hide ${def.label}` : `Show ${def.label}`}
        >
          {reveal ? <EyeOff size={15} /> : <Eye size={15} />}
        </button>
      )}
      <button
        type="button"
        className="adm-icon-btn"
        onClick={copy}
        disabled={!value}
        aria-label={`Copy ${def.label}`}
      >
        {copied ? <Check size={15} color="var(--phosphor)" /> : <Copy size={15} />}
      </button>
      {onRemove && !readonly && (
        <button
          type="button"
          className="adm-icon-btn danger"
          onClick={onRemove}
          aria-label={`Remove ${def.label}`}
        >
          <Trash2 size={15} />
        </button>
      )}
    </div>
  );
}

// ─── AI: the key relay ──────────────────────────────────────────────────────

function AiPanel({
  group,
  ctx,
  status,
  now,
  onTested,
}: {
  group: AdminKeyGroup;
  ctx: Ctx;
  status: AdminAiStatus | null;
  now: number;
  onTested: () => void;
}) {
  const { checking, result, run } = useCheck(group, ctx.changes);
  const [editing, setEditing] = useState<string | null>(null);
  const model = group.keys.find((k) => k.name === 'GEMINI_MODEL')!;

  // The chain is the filled slots in order, plus the one being added.
  const values = RELAY.map((k) => ctx.valueOf(k.name));
  const filled = values.filter(Boolean).length;
  const shown = Math.max(1, filled, editing ? RELAY_NAMES.indexOf(editing) + 1 : 0);

  // Reorder and remove rewrite every slot, so the chain stays gap-free:
  // GEMINI_API_KEY is always the primary, _2 the first backup, and so on.
  const rewrite = (next: string[]) => {
    RELAY.forEach((k, i) => {
      if ((next[i] ?? '') !== ctx.valueOf(k.name)) ctx.setValue(k.name, next[i] ?? '');
    });
  };
  const move = (i: number, dir: -1 | 1) => {
    const list = values.slice(0, shown);
    [list[i], list[i + dir]] = [list[i + dir], list[i]];
    rewrite(list);
    setEditing(null);
  };
  const remove = (i: number) => {
    const list = values.filter((_, j) => j !== i);
    rewrite(list);
    setEditing(null);
  };

  const health = new Map(status?.keys.map((k) => [k.slot, k]));
  const testBySlot = new Map(result?.keys?.map((k) => [k.slot, k]));
  const counts = { live: 0, standby: 0, cooling: 0, rejected: 0 };

  const reels = RELAY.slice(0, shown).map((def, i) => {
    const value = values[i];
    const dirty = def.name in ctx.changes;
    const h = dirty ? undefined : health.get(def.name);
    const test = testBySlot.get(def.name);
    const kind: 'live' | 'standby' | 'cooling' | 'rejected' | 'unsaved' | 'empty' = !value
      ? 'empty'
      : dirty
        ? 'unsaved'
        : (h?.health ?? 'standby');
    if (kind in counts) counts[kind as keyof typeof counts] += 1;

    const pill =
      kind === 'live'
        ? 'Live'
        : kind === 'cooling'
          ? 'Out of quota'
          : kind === 'rejected'
            ? 'Rejected'
            : kind === 'unsaved'
              ? 'Not saved'
              : kind === 'empty'
                ? 'Empty'
                : 'Standby';

    let meta: string;
    let metaTone = '';
    if (test) {
      meta = test.message;
      metaTone = test.ok ? 'ok' : 'bad';
    } else if (kind === 'empty') meta = 'Paste a Gemini API key to use it.';
    else if (kind === 'unsaved') meta = 'Save to put it in the relay.';
    else if (kind === 'cooling' && h?.until)
      meta =
        h.reason === 'quota-day'
          ? `Daily limit reached · back at ${clockTime(h.until)}`
          : `Per-minute limit · back at ${clockTime(h.until)}`;
    else if (kind === 'rejected')
      meta = `Google rejected this key · retrying at ${clockTime(h!.until!)}`;
    else if (kind === 'live')
      meta = h?.lastOkAt
        ? `Answered ${ago(h.lastOkAt, now)}${h.answered ? ` · ${h.answered} answered since the server started` : ''}`
        : 'Answers every question while it has quota.';
    else
      meta = h?.lastOkAt
        ? `Last answered ${ago(h.lastOkAt, now)} · takes over if the keys above run out`
        : 'Takes over if the keys above run out.';

    const isEditing = editing === def.name || kind === 'empty';
    return (
      <div
        key={def.name}
        className={`adm-reel ${kind === 'empty' || kind === 'unsaved' ? '' : kind}`}
      >
        <span className="adm-reel-n">{i + 1}</span>
        <div className="adm-reel-card">
          <div className="adm-reel-top">
            <span className="adm-reel-name">{i === 0 ? 'Primary' : `Backup ${i}`}</span>
            <span className={`adm-state ${kind === 'empty' ? 'standby' : kind}`}>{pill}</span>
            {value && <span className="adm-fingerprint">{fingerprint(value)}</span>}
          </div>
          <div className={`adm-reel-meta ${metaTone}`}>{meta}</div>
          {isEditing && (
            <div className="adm-reel-edit">
              <SecretInput
                id={`key-${def.name}`}
                def={{ ...def, label: i === 0 ? 'primary key' : `backup key ${i}` }}
                value={value}
                onChange={(v) => ctx.setValue(def.name, v)}
                readonly={ctx.readonly}
                invalid={!!ctx.errors[def.name]}
                placeholder={def.placeholder}
                onRemove={value || i > 0 ? () => remove(i) : undefined}
                autoFocus={editing === def.name}
              />
              {ctx.errors[def.name] && <p className="adm-hint error">{ctx.errors[def.name]}</p>}
            </div>
          )}
        </div>
        {!ctx.readonly && (
          <div className="adm-reel-tools">
            {value && (
              <button
                className="adm-icon-btn"
                aria-label={`${isEditing ? 'Close' : 'Edit'} key ${i + 1}`}
                aria-pressed={isEditing}
                onClick={() => setEditing(isEditing ? null : def.name)}
              >
                <Pencil size={15} />
              </button>
            )}
            {i > 0 && value && (
              <button
                className="adm-icon-btn"
                aria-label={`Move key ${i + 1} up`}
                onClick={() => move(i, -1)}
              >
                <ArrowUp size={15} />
              </button>
            )}
            {i < shown - 1 && value && values[i + 1] && (
              <button
                className="adm-icon-btn"
                aria-label={`Move key ${i + 1} down`}
                onClick={() => move(i, 1)}
              >
                <ArrowDown size={15} />
              </button>
            )}
          </div>
        )}
      </div>
    );
  });

  const canAdd = !ctx.readonly && filled === shown && shown < RELAY.length;

  return (
    <section className="adm-panel" id={`sec-${group.id}`} aria-labelledby={`title-${group.id}`}>
      <PanelHead
        group={group}
        checking={checking}
        onCheck={() => run('gemini').then(onTested)}
        checkLabel={filled > 1 ? 'Test all keys' : 'Test key'}
      />
      <div className="adm-panel-body">
        {result && !result.keys?.length && <ResultLine result={result} />}
        <div className="adm-relay" aria-label="Key relay, tried in order">
          {reels}
          {canAdd && (
            <button className="adm-add-reel" onClick={() => setEditing(RELAY_NAMES[shown])}>
              <Plus size={15} /> Add a backup key
              <span className="mono">
                {filled} of {RELAY.length}
              </span>
            </button>
          )}
        </div>

        <div className="adm-relay-note">
          <Info size={15} />
          <span>
            Every question starts at key 1. When Google says a key is out of quota, the next one
            answers instead, and the first takes over again by itself once its quota resets. Keys
            from <b>different Google projects</b> each bring their own quota.
          </span>
        </div>

        <KeyField def={model} ctx={ctx} />
      </div>
      {filled > 0 && (
        <div className="adm-panel-foot">
          <GroupLights group={group} valueOf={ctx.valueOf} ai={status} />
          {[
            counts.live && `${counts.live} live`,
            counts.standby && `${counts.standby} standby`,
            counts.cooling && `${counts.cooling} cooling down`,
            counts.rejected && `${counts.rejected} rejected`,
          ]
            .filter(Boolean)
            .join(' · ') || `${filled} key${filled === 1 ? '' : 's'}`}
          {status && (
            <span style={{ marginLeft: 'auto' }} className="mono">
              {status.model}
            </span>
          )}
        </div>
      )}
    </section>
  );
}

// ─── Activity log ───────────────────────────────────────────────────────────

type LogFilter = 'all' | 'signin' | 'changes' | 'failed';
const FILTERS: { id: LogFilter; label: string; match: (e: AdminAuditEntry) => boolean }[] = [
  { id: 'all', label: 'All', match: () => true },
  {
    id: 'signin',
    label: 'Sign-ins',
    match: (e) => e.action === 'login' || e.action === 'logout' || e.action.startsWith('login_'),
  },
  {
    id: 'changes',
    label: 'Changes',
    match: (e) => ['save', 'restore', 'redeploy', 'backup'].includes(e.action),
  },
  { id: 'failed', label: 'Failed', match: (e) => !e.ok },
];

function entryTitle(e: AdminAuditEntry): string {
  const n = e.keys?.length ?? 0;
  switch (e.action) {
    case 'login':
      return 'Signed in';
    case 'login_failed':
      return 'Wrong password';
    case 'login_locked':
      return 'Locked out after wrong passwords';
    case 'logout':
      return 'Signed out';
    case 'view':
      return 'Opened the keys';
    case 'save':
      return e.ok ? `Saved ${n} setting${n === 1 ? '' : 's'}` : 'Save rejected';
    case 'test':
      return e.detail?.startsWith('Supabase') ? 'Tested the database' : 'Tested the Gemini keys';
    case 'backup':
      return 'Downloaded a backup';
    case 'restore':
      return 'Loaded a backup file';
    case 'redeploy':
      return e.ok ? 'Started a deploy' : 'Deploy failed to start';
  }
}

function EntryIcon({ e }: { e: AdminAuditEntry }) {
  const size = 15;
  const tone = !e.ok
    ? 'bad'
    : e.action === 'login' || e.action === 'save' || e.action === 'redeploy'
      ? 'good'
      : e.action === 'test' || e.action === 'backup' || e.action === 'restore'
        ? 'note'
        : '';
  const Icon =
    e.action === 'login'
      ? LogIn
      : e.action === 'login_failed'
        ? ShieldAlert
        : e.action === 'login_locked'
          ? ShieldX
          : e.action === 'logout'
            ? LogOut
            : e.action === 'view'
              ? Eye
              : e.action === 'save'
                ? Save
                : e.action === 'test'
                  ? FlaskConical
                  : e.action === 'backup'
                    ? Download
                    : e.action === 'restore'
                      ? Upload
                      : Rocket;
  return (
    <span className={`adm-log-icon ${tone}`}>
      <Icon size={size} />
    </span>
  );
}

function dayLabel(at: number, now: number): string {
  const d = new Date(at);
  const today = new Date(now);
  const yesterday = new Date(now - 86_400_000);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(d, today)) return 'Today';
  if (same(d, yesterday)) return 'Yesterday';
  return d.toLocaleDateString([], {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric',
  });
}

function prettyIp(ip: string): string {
  return ip === 'local' || ip === '::1' || ip === '127.0.0.1' || ip === '::ffff:127.0.0.1'
    ? 'This computer'
    : ip;
}

function ActivityPanel({
  audit,
  now,
  loadingMore,
  onMore,
  onRefresh,
}: {
  audit: AdminAuditResponse | null;
  now: number;
  loadingMore: boolean;
  onMore: () => void;
  onRefresh: () => void;
}) {
  const [filter, setFilter] = useState<LogFilter>('all');
  const entries = audit?.entries ?? [];
  const shown = entries.filter(FILTERS.find((f) => f.id === filter)!.match);
  const failedCount = entries.filter((e) => !e.ok).length;

  let lastDay = '';
  const rows: React.ReactNode[] = [];
  for (const e of shown) {
    const day = dayLabel(e.at, now);
    if (day !== lastDay) {
      rows.push(
        <div key={`d-${e.id}`} className="adm-log-day">
          {day}
        </div>
      );
      lastDay = day;
    }
    const DeviceIcon = e.device === 'Phone' ? Smartphone : e.device === 'Tablet' ? Tablet : Monitor;
    const mine = !!audit?.session && e.session === audit.session;
    rows.push(
      <div key={e.id} className="adm-log-row">
        <EntryIcon e={e} />
        <div className="adm-log-body" style={{ minWidth: 0 }}>
          <div className={`adm-log-title ${e.ok ? '' : 'bad'}`}>
            {entryTitle(e)}
            {mine && <span className="adm-this-device">This session</span>}
          </div>
          <div className="adm-log-where">
            <span>
              <DeviceIcon size={13} />
              {e.browser} · {e.os}
              {e.device === 'Phone' || e.device === 'Tablet' ? ` · ${e.device}` : ''}
            </span>
            <span>
              <Globe size={13} />
              <span className="mono">{prettyIp(e.ip)}</span>
              {e.location && <span>· {e.location}</span>}
            </span>
          </div>
          {e.detail && e.action !== 'view' && e.action !== 'login_failed' && (
            <div className="adm-log-detail">{e.detail}</div>
          )}
          {!!e.keys?.length && e.action !== 'backup' && (
            <div className="adm-log-keys">
              {e.keys.map((k) => (
                <code key={k}>{k}</code>
              ))}
            </div>
          )}
        </div>
        <time
          className="adm-log-time"
          dateTime={new Date(e.at).toISOString()}
          title={new Date(e.at).toLocaleString()}
        >
          {now - e.at < 3_600_000 ? ago(e.at, now) : clockTime(e.at)}
        </time>
      </div>
    );
  }

  return (
    <section className="adm-panel" id="sec-activity" aria-labelledby="title-activity">
      <div className="adm-panel-head">
        <div className="grow">
          <h2 className="adm-panel-title" id="title-activity">
            <History size={15} />
            Activity
          </h2>
          <p className="adm-panel-sub">
            Every sign-in, change and test, with the device and network it came from. Key names are
            recorded; their values and passwords never are.
          </p>
        </div>
        <button className="adm-btn adm-btn-quiet" onClick={onRefresh}>
          Refresh
        </button>
      </div>
      <div className="adm-panel-body">
        <div className="adm-filters" role="group" aria-label="Filter activity">
          {FILTERS.map((f) => (
            <button key={f.id} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
              {f.label}
              {f.id === 'failed' && failedCount > 0 && (
                <span className="mono bad">{failedCount}</span>
              )}
            </button>
          ))}
        </div>
        {!audit ? (
          <div className="adm-log-empty">
            <Loader2 size={18} className="adm-spin" style={{ margin: '0 auto' }} />
          </div>
        ) : shown.length ? (
          <div className="adm-log">{rows}</div>
        ) : (
          <div className="adm-log-empty">
            {filter === 'all' ? 'Nothing recorded yet.' : 'Nothing matches this filter.'}
          </div>
        )}
        {audit?.more && (
          <button className="adm-btn adm-btn-quiet" onClick={onMore} disabled={loadingMore}>
            {loadingMore ? <Loader2 size={14} className="adm-spin" /> : null}
            Show older
          </button>
        )}
      </div>
      {audit && (
        <div className="adm-panel-foot">
          {audit.storage === 'file'
            ? 'Kept in website/.admin/audit.jsonl on this computer'
            : audit.storage === 'netlify'
              ? 'Kept in Netlify Blobs for this site'
              : `Kept in server memory only; it resets when the server restarts${
                  audit.storageProblem ? ` (Netlify Blobs: ${audit.storageProblem})` : ''
                }`}
          {' · newest 1,000 entries'}
        </div>
      )}
    </section>
  );
}
