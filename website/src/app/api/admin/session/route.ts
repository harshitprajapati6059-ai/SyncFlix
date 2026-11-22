/**
 * Admin console sign-in.
 *   GET    -> AdminSessionInfo (is the console on, am I signed in, where do saves go)
 *   POST   { password } -> sets the session cookie
 *   DELETE -> signs out
 */

import {
  ADMIN_COOKIE,
  adminJson,
  adminPassword,
  clearLoginFailures,
  clientIp,
  cookieOptions,
  sessionExpiry,
  isTrustedMutation,
  loginLockedFor,
  passwordMatches,
  recordLoginFailure,
  sessionCookieValue,
} from '@/lib/admin/auth';
import { storeMode } from '@/lib/admin/store';
import { recordAudit, sessionTagFor } from '@/lib/admin/audit';
import type { AdminSessionInfo } from '@/lib/admin/keys';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  if (!adminPassword())
    return adminJson<AdminSessionInfo>({ enabled: false, authenticated: false });
  const expiresAt = sessionExpiry(request);
  const info: AdminSessionInfo = { enabled: true, authenticated: expiresAt !== null };
  if (expiresAt !== null) {
    const { mode, target, readonlyReason } = storeMode();
    Object.assign(info, { mode, target, readonlyReason, expiresAt });
  }
  return adminJson(info);
}

export async function POST(request: Request) {
  if (!adminPassword()) return adminJson({ error: 'not_found' }, 404);
  if (!isTrustedMutation(request)) return adminJson({ error: 'forbidden' }, 403);

  const ip = clientIp(request);
  const wait = loginLockedFor(ip);
  if (wait > 0) return adminJson({ error: 'locked', retryAfter: wait }, 429);

  let password = '';
  try {
    const body = (await request.json()) as { password?: unknown };
    if (typeof body?.password === 'string') password = body.password.slice(0, 512);
  } catch {
    return adminJson({ error: 'bad_request' }, 400);
  }

  if (!passwordMatches(password)) {
    recordLoginFailure(ip);
    // Slow every wrong guess down, on top of the per-IP cap.
    await new Promise((r) => setTimeout(r, 700));
    const locked = loginLockedFor(ip);
    await recordAudit(request, locked ? 'login_locked' : 'login_failed', {
      ok: false,
      detail: locked
        ? `Locked out for ${Math.ceil(locked / 60)} min after repeated wrong passwords`
        : 'Wrong password',
    });
    return adminJson(
      { error: locked ? 'locked' : 'wrong_password', retryAfter: locked || undefined },
      locked ? 429 : 401
    );
  }

  clearLoginFailures(ip);
  const { value, maxAge } = sessionCookieValue();
  await recordAudit(request, 'login', { session: sessionTagFor(value) });
  const res = adminJson({ ok: true });
  res.cookies.set(ADMIN_COOKIE, value, cookieOptions(maxAge));
  return res;
}

export async function DELETE(request: Request) {
  if (!isTrustedMutation(request)) return adminJson({ error: 'forbidden' }, 403);
  if (sessionExpiry(request) !== null) await recordAudit(request, 'logout');
  const res = adminJson({ ok: true });
  res.cookies.set(ADMIN_COOKIE, '', cookieOptions(0));
  return res;
}
