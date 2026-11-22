/**
 * Admin console activity log.
 *   GET  ?before=<epoch ms>&limit=<n> -> AdminAuditResponse, newest first
 *   POST { action: 'backup' | 'restore', keys?: string[] } -> records an action
 *        that happens entirely in the browser (downloading or loading a backup)
 */

import { adminJson, guard } from '@/lib/admin/auth';
import { auditStorage, listAudit, recordAudit, sessionTag } from '@/lib/admin/audit';
import { ADMIN_KEY_NAMES, type AdminAuditResponse } from '@/lib/admin/keys';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  const blocked = guard(request, { mutation: false });
  if (blocked) return blocked;
  const url = new URL(request.url);
  const before = Number(url.searchParams.get('before')) || Infinity;
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 50, 1), 200);
  const all = await listAudit();
  const page = all.filter((e) => e.at < before);
  const day = Date.now() - 24 * 60 * 60 * 1000;
  return adminJson<AdminAuditResponse>({
    entries: page.slice(0, limit),
    more: page.length > limit,
    session: sessionTag(request) ?? null,
    ...(({ storage, problem }) => ({ storage, storageProblem: problem }))(auditStorage()),
    failedLast24h: all.filter(
      (e) => e.at > day && (e.action === 'login_failed' || e.action === 'login_locked')
    ).length,
  });
}

export async function POST(request: Request) {
  const blocked = guard(request, { mutation: true });
  if (blocked) return blocked;
  let body: { action?: unknown; keys?: unknown };
  try {
    body = await request.json();
  } catch {
    return adminJson({ error: 'bad_request' }, 400);
  }
  if (body.action !== 'backup' && body.action !== 'restore') {
    return adminJson({ error: 'bad_request' }, 400);
  }
  const keys = Array.isArray(body.keys)
    ? body.keys.filter((k): k is string => typeof k === 'string' && ADMIN_KEY_NAMES.has(k))
    : undefined;
  await recordAudit(request, body.action, {
    keys,
    detail:
      body.action === 'backup'
        ? 'Downloaded a backup file of the keys'
        : `Loaded ${keys?.length ?? 0} keys from a backup file (not saved yet)`,
  });
  return adminJson({ ok: true });
}
