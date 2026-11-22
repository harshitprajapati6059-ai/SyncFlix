/**
 * Supabase keep-alive (Netlify Scheduled Function).
 *
 * Supabase pauses a free-tier project after about a week without database
 * activity, and a paused project that nobody restores is eventually deleted -
 * which is how the original project was lost. SyncFlix itself only uses
 * Realtime broadcast, which does not touch Postgres, so even a busy site can
 * look "inactive" to Supabase.
 *
 * Once a day this calls the `keepalive()` SQL function (see
 * ../../supabase/keepalive.sql) through the REST API. That is a real query
 * against the database, so the project always shows recent activity.
 *
 * Check it: Netlify → Logs → Functions → supabase-keepalive. It also has a
 * "Run now" button there. A failure returns 500 and logs why.
 */

export default async function handler(): Promise<Response> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !key) {
    console.error('[keepalive] NEXT_PUBLIC_SUPABASE_URL / _ANON_KEY are not set in Netlify.');
    return new Response('Supabase env vars missing', { status: 500 });
  }

  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/rest/v1/rpc/keepalive`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(20_000),
    });
    const body = await res.text();

    if (!res.ok) {
      // 404 here almost always means keepalive.sql was never run on this project.
      console.error(`[keepalive] Supabase answered ${res.status}: ${body.slice(0, 300)}`);
      return new Response(`Supabase error ${res.status}`, { status: 500 });
    }

    console.log(`[keepalive] ok - database time ${body}`);
    return new Response(`ok ${body}`);
  } catch (err) {
    // Unreachable host = project paused or deleted. Restore it in the dashboard now.
    console.error('[keepalive] could not reach Supabase:', err);
    return new Response('Supabase unreachable', { status: 500 });
  }
}

// Daily at 06:00 UTC. Supabase pauses after ~7 idle days, so this leaves a
// week of margin even if several runs fail in a row.
export const config = { schedule: '0 6 * * *' };
