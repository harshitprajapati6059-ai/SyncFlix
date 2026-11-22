/**
 * Admin console: how each Gemini key stands right now (live, standby, cooling
 * down after a quota hit, or rejected), as this server process has seen it.
 */

import { adminJson, guard } from '@/lib/admin/auth';
import type { AdminAiStatus } from '@/lib/admin/keys';
import { aiModels, keyStatuses } from '@/lib/ai/keyPool';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  const blocked = guard(request, { mutation: false });
  if (blocked) return blocked;
  return adminJson<AdminAiStatus>({ model: aiModels()[0], keys: keyStatuses() });
}
