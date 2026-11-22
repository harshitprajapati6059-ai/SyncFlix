/**
 * Admin console: try a set of credentials before saving them.
 *   POST { check: 'gemini' | 'supabase', values: { KEY: value } }
 * Values left out fall back to what is saved, so "Test" works both on edits
 * and on the current settings.
 */

import { adminJson, guard } from '@/lib/admin/auth';
import { ADMIN_KEYS, type AdminCheckResult, type AdminKeyCheck } from '@/lib/admin/keys';
import { aiModels } from '@/lib/ai/keyPool';
import { recordAudit } from '@/lib/admin/audit';
import { readValues } from '@/lib/admin/store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const RELAY = ADMIN_KEYS.filter((k) => k.relay).sort((a, b) => a.relay! - b.relay!);

async function checkGeminiKey(key: string, model: string): Promise<AdminCheckResult> {
  let res: Response;
  try {
    // A real (tiny) generation, not just a model lookup: a key can list models
    // fine and still be out of generation quota, which is what matters here.
    res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'Reply with: ok' }] }],
          generationConfig: { maxOutputTokens: 5 },
        }),
        cache: 'no-store',
        signal: AbortSignal.timeout(10000),
      }
    );
  } catch {
    return { ok: false, message: 'Google did not answer in time.' };
  }
  if (res.ok) return { ok: true, message: `Works on ${model}.` };
  if (res.status === 400 || res.status === 401 || res.status === 403)
    return { ok: false, message: 'Google rejected this key.' };
  if (res.status === 429) return { ok: false, message: 'Valid, but out of quota right now.' };
  if (res.status === 404)
    return { ok: false, message: `Valid, but ${model} isn't available to it.` };
  if (res.status === 503) return { ok: true, message: `Valid. ${model} is busy right now.` };
  return { ok: false, message: `Google answered ${res.status}.` };
}

async function checkGemini(pick: (name: string) => string): Promise<AdminCheckResult> {
  const model = pick('GEMINI_MODEL') || aiModels()[0];
  const present = RELAY.map((k) => ({ slot: k.name, label: k.label, key: pick(k.name) })).filter(
    (k) => k.key
  );
  if (!present.length) return { ok: false, message: 'No API key set.' };
  const results = await Promise.all(
    present.map(async (k) => ({
      slot: k.slot,
      label: k.label,
      ...(await checkGeminiKey(k.key, model)),
    }))
  );
  const working = results.filter((r) => r.ok).length;
  return {
    ok: working > 0,
    message:
      working === results.length
        ? `All ${results.length} key${results.length === 1 ? '' : 's'} work.`
        : working
          ? `${working} of ${results.length} keys work. ${results
              .filter((r) => !r.ok)
              .map((r) => `${r.label}: ${r.message}`)
              .join(' ')}`
          : `No key works. ${results.map((r) => `${r.label}: ${r.message}`).join(' ')}`,
    keys: results.map(({ slot, ok, message }) => ({ slot, ok, message })),
  };
}

async function checkSupabase(url: string, anon: string): Promise<AdminCheckResult> {
  if (!url || !anon)
    return { ok: false, message: 'Both the project URL and the anon key are needed.' };
  let base: URL;
  try {
    base = new URL(url);
  } catch {
    return { ok: false, message: 'The project URL is not a valid address.' };
  }
  if (base.protocol !== 'https:')
    return { ok: false, message: 'The project URL must start with https://' };
  const res = await fetch(new URL('/auth/v1/settings', base), {
    headers: { apikey: anon, Authorization: `Bearer ${anon}` },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (res.ok) return { ok: true, message: 'Connected. The URL and anon key belong together.' };
  if (res.status === 401 || res.status === 403)
    return { ok: false, message: 'The project answered, but rejected this anon key.' };
  return {
    ok: false,
    message: `The project answered ${res.status}. Check the URL, and that the project isn't paused.`,
  };
}

export async function POST(request: Request) {
  const blocked = guard(request, { mutation: true });
  if (blocked) return blocked;

  let check: AdminKeyCheck;
  let given: Record<string, unknown>;
  try {
    const body = (await request.json()) as {
      check?: AdminKeyCheck;
      values?: Record<string, unknown>;
    };
    if (body?.check !== 'gemini' && body?.check !== 'supabase') {
      return adminJson({ error: 'bad_request' }, 400);
    }
    check = body.check;
    given = body.values && typeof body.values === 'object' ? body.values : {};
  } catch {
    return adminJson({ error: 'bad_request' }, 400);
  }

  let saved: Record<string, { value: string }> = {};
  try {
    saved = await readValues();
  } catch {
    // Testing typed-in values still works without the store.
  }
  const pick = (name: string) => {
    const v = given[name];
    return (typeof v === 'string' ? v : (saved[name]?.value ?? '')).trim();
  };

  try {
    const result =
      check === 'gemini'
        ? await checkGemini(pick)
        : await checkSupabase(
            pick('NEXT_PUBLIC_SUPABASE_URL'),
            pick('NEXT_PUBLIC_SUPABASE_ANON_KEY')
          );
    await recordAudit(request, 'test', {
      ok: result.ok,
      detail: `${check === 'gemini' ? 'Gemini keys' : 'Supabase'}: ${result.message}`,
    });
    return adminJson(result);
  } catch {
    return adminJson<AdminCheckResult>({
      ok: false,
      message: 'Could not reach the service (timed out or blocked).',
    });
  }
}
