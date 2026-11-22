/**
 * Admin console settings.
 *   GET -> AdminEnvResponse: the current value of every managed key
 *   PUT { changes: { KEY: value } } -> writes them ('' clears a key)
 */

import { adminJson, guard } from '@/lib/admin/auth';
import { ADMIN_KEYS, invalidValue, type AdminEnvResponse } from '@/lib/admin/keys';
import { NetlifyError, readValues, storeMode, writeValues } from '@/lib/admin/store';
import { resetPool } from '@/lib/ai/keyPool';
import { recordAudit } from '@/lib/admin/audit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const byName = new Map(ADMIN_KEYS.map((k) => [k.name, k]));

function failure(e: unknown) {
  if (e instanceof NetlifyError) {
    const message =
      e.status === 401 || e.status === 403
        ? 'Netlify refused the token. Check NETLIFY_AUTH_TOKEN.'
        : e.status === 404
          ? 'Netlify could not find the site. Check NETLIFY_SITE_ID.'
          : 'Netlify returned an error.';
    return adminJson({ error: 'upstream', message }, 502);
  }
  console.error('[admin] store error', e);
  return adminJson({ error: 'internal', message: 'Could not reach the settings store.' }, 500);
}

export async function GET(request: Request) {
  const blocked = guard(request, { mutation: false });
  if (blocked) return blocked;
  try {
    const { mode } = storeMode();
    const values = await readValues();
    // The values travel to the browser here, so this is "saw the keys".
    // Once per session per 10 minutes: reloading the page is not news.
    await recordAudit(request, 'view', { detail: 'Opened the keys', dedupeMs: 10 * 60 * 1000 });
    return adminJson<AdminEnvResponse>({ mode, values });
  } catch (e) {
    return failure(e);
  }
}

export async function PUT(request: Request) {
  const blocked = guard(request, { mutation: true });
  if (blocked) return blocked;
  if (storeMode().mode === 'readonly') return adminJson({ error: 'readonly' }, 409);

  let changes: Record<string, unknown>;
  try {
    const body = (await request.json()) as { changes?: unknown };
    if (!body?.changes || typeof body.changes !== 'object' || Array.isArray(body.changes)) {
      return adminJson({ error: 'bad_request' }, 400);
    }
    changes = body.changes as Record<string, unknown>;
  } catch {
    return adminJson({ error: 'bad_request' }, 400);
  }

  const errors: Record<string, string> = {};
  const clean: Record<string, string> = {};
  for (const [name, raw] of Object.entries(changes)) {
    const key = byName.get(name);
    if (!key) {
      errors[name] = 'Not a setting this console manages.';
      continue;
    }
    if (typeof raw !== 'string') {
      errors[name] = 'Must be text.';
      continue;
    }
    const value = raw.trim();
    const problem = invalidValue(key, value);
    if (problem) errors[name] = problem;
    else clean[name] = value;
  }
  if (Object.keys(errors).length) {
    await recordAudit(request, 'save', {
      ok: false,
      keys: Object.keys(errors),
      detail: 'Rejected: invalid values',
    });
    return adminJson({ error: 'invalid', errors }, 422);
  }
  if (!Object.keys(clean).length) return adminJson({ ok: true, saved: [] });

  try {
    await writeValues(clean);
    // New or reordered keys: what was learned about the old ones no longer applies.
    if (Object.keys(clean).some((k) => k.startsWith('GEMINI_'))) resetPool();
    // Names only: values never go to the logs.
    console.info('[admin] updated', Object.keys(clean).join(', '));
    const removed = Object.keys(clean).filter((k) => clean[k] === '');
    await recordAudit(request, 'save', {
      keys: Object.keys(clean),
      detail: removed.length ? `Removed ${removed.join(', ')}` : undefined,
    });
    return adminJson({ ok: true, saved: Object.keys(clean) });
  } catch (e) {
    return failure(e);
  }
}
