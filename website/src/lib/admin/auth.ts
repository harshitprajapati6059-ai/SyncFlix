/**
 * Password gate for the admin console. Server-only.
 *
 * - The password is ADMIN_PASSWORD from the environment (8+ characters). With
 *   it unset the console is off entirely: every admin route answers 404.
 * - A correct password earns an HttpOnly, SameSite=Strict cookie holding an
 *   expiry and an HMAC of it. The HMAC key is derived from the password, so
 *   changing ADMIN_PASSWORD signs every existing session out.
 * - Wrong guesses are slowed and capped per IP.
 * - Every state-changing request must come from this site's own origin and
 *   carry a JSON body, so another site can't drive a signed-in admin's browser.
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';

export const ADMIN_COOKIE = 'sf_admin';
const SESSION_MS = 8 * 60 * 60 * 1000;
const MIN_PASSWORD = 8;

export function adminPassword(): string | null {
  const p = process.env.ADMIN_PASSWORD;
  return p && p.length >= MIN_PASSWORD ? p : null;
}

function signingKey(password: string): Buffer {
  return createHash('sha256')
    .update(`syncflix-admin-session\0${password}\0${process.env.ADMIN_SESSION_SECRET ?? ''}`)
    .digest();
}

function sign(exp: number, password: string): string {
  return createHmac('sha256', signingKey(password)).update(String(exp)).digest('base64url');
}

function safeEqual(a: string, b: string): boolean {
  // Hash first so the comparison is constant-time whatever the lengths.
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

export function passwordMatches(candidate: string): boolean {
  const p = adminPassword();
  return !!p && safeEqual(candidate, p);
}

export function sessionCookieValue(): { value: string; maxAge: number } {
  const p = adminPassword();
  if (!p) throw new Error('admin disabled');
  const exp = Date.now() + SESSION_MS;
  return { value: `${exp}.${sign(exp, p)}`, maxAge: SESSION_MS / 1000 };
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** The session's expiry (epoch ms) when the request carries a valid one, else null. */
export function sessionExpiry(request: Request): number | null {
  const p = adminPassword();
  if (!p) return null;
  const raw = readCookie(request, ADMIN_COOKIE);
  if (!raw) return null;
  const dot = raw.indexOf('.');
  if (dot <= 0) return null;
  const exp = Number(raw.slice(0, dot));
  if (!Number.isFinite(exp) || exp < Date.now()) return null;
  return safeEqual(raw.slice(dot + 1), sign(exp, p)) ? exp : null;
}

export function isAuthenticated(request: Request): boolean {
  return sessionExpiry(request) !== null;
}

export function cookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict' as const,
    path: '/api/admin',
    maxAge,
  };
}

export function clientIp(request: Request): string {
  return (
    request.headers.get('x-nf-client-connection-ip') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'local'
  );
}

// Failed logins per IP. Per instance only, like the AI limiter, but a serverless
// instance lives long enough that this still turns guessing into a crawl.
const FAIL_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILS = 5;
const fails = new Map<string, number[]>();

export function loginLockedFor(ip: string): number {
  const now = Date.now();
  const recent = (fails.get(ip) ?? []).filter((t) => now - t < FAIL_WINDOW_MS);
  fails.set(ip, recent);
  if (recent.length < MAX_FAILS) return 0;
  return Math.ceil((recent[0] + FAIL_WINDOW_MS - now) / 1000);
}

export function recordLoginFailure(ip: string) {
  const list = fails.get(ip) ?? [];
  list.push(Date.now());
  fails.set(ip, list);
  if (fails.size > 5000) fails.clear();
}

export function clearLoginFailures(ip: string) {
  fails.delete(ip);
}

/** Same-origin, JSON-bodied, or it isn't a request this console made. */
export function isTrustedMutation(request: Request): boolean {
  const type = request.headers.get('content-type') ?? '';
  if (!type.toLowerCase().startsWith('application/json')) return false;
  const origin = request.headers.get('origin');
  if (!origin) return false;
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

const NO_STORE = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };

export function adminJson<T>(body: T, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

/**
 * The common gate for every route that needs a signed-in admin. Returns the
 * response to send when the request doesn't pass, or null when it does.
 */
export function guard(request: Request, { mutation }: { mutation: boolean }) {
  if (!adminPassword()) return adminJson({ error: 'not_found' }, 404);
  if (mutation && !isTrustedMutation(request)) return adminJson({ error: 'forbidden' }, 403);
  if (!isAuthenticated(request)) return adminJson({ error: 'unauthorized' }, 401);
  return null;
}
