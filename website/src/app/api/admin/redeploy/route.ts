/** Admin console: start a fresh Netlify deploy so saved settings take effect. */

import { adminJson, guard } from '@/lib/admin/auth';
import { NetlifyError, storeMode, triggerRedeploy } from '@/lib/admin/store';
import { recordAudit } from '@/lib/admin/audit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  const blocked = guard(request, { mutation: true });
  if (blocked) return blocked;
  if (storeMode().mode !== 'netlify') return adminJson({ error: 'not_netlify' }, 409);
  try {
    await triggerRedeploy();
    await recordAudit(request, 'redeploy', { detail: 'Started a Netlify deploy' });
    return adminJson({ ok: true });
  } catch (e) {
    const status = e instanceof NetlifyError ? ` (${e.status})` : '';
    console.error('[admin] redeploy failed', e);
    await recordAudit(request, 'redeploy', { ok: false, detail: `Deploy did not start${status}` });
    return adminJson(
      { error: 'upstream', message: `Netlify did not start the deploy${status}.` },
      502
    );
  }
}
