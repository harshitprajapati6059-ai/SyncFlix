-- Run once per Supabase project: Dashboard → SQL Editor → New query → paste → Run.
--
-- Gives the daily Netlify keep-alive (netlify/functions/supabase-keepalive.mts)
-- something real to query, so the free-tier project never counts as inactive
-- and gets paused. It only returns the current time: no table, no data, and
-- nothing the public anon key can use to change anything.

create or replace function public.keepalive()
returns timestamptz
language sql
stable
as $$
  select now();
$$;

revoke all on function public.keepalive() from public;
grant execute on function public.keepalive() to anon, authenticated;
