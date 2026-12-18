-- supabase/migrations/20261218000001_two_step.sql
-- 2-step sign-in enforced by the database, not only by the app screens:
-- a signed-in user can read or change data only after Google sign-in, or a password sign-in completed with the
-- Google Authenticator code (session level aal2). A password alone (aal1) gets nothing — except logins created before
-- 2-step was added (created up to the end of 19 Dec 2026, India time), which keep signing in with their password alone.
-- Applies to every table in public that has row level security. Functions using the service role are not affected.
-- Run this after you've checked that "Continue with Google" and the authenticator code both work.
-- New tables added later: run this file again (safe to run more than once).

create or replace function public.mfa_ok() returns boolean
language sql stable
security definer
set search_path = ''
as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
      or exists (select 1 from auth.users u where u.id = auth.uid() and u.created_at < '2026-12-19T18:30:00Z'::timestamptz)
      or exists (
        select 1 from jsonb_array_elements(coalesce(auth.jwt() -> 'amr', '[]'::jsonb)) a
        where a ->> 'method' = 'oauth' or a ->> 'method' like 'sso%'
      )
$$;

do $$
declare
  t record;
begin
  for t in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
  loop
    execute format('drop policy if exists "2-step required" on public.%I', t.relname);
    execute format('create policy "2-step required" on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t.relname);
  end loop;
end $$;

notify pgrst, 'reload schema';
