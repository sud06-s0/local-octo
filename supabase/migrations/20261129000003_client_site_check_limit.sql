-- supabase/migrations/20261129000003_client_site_check_limit.sql
-- Clients can run the Website & AI SEO check once per calendar month; agency logins are unlimited.
-- Set only by the audit Edge Function. Safe to run more than once.
alter table public.businesses add column if not exists last_client_site_check_at timestamptz;
grant select (last_client_site_check_at) on public.businesses to authenticated;
notify pgrst, 'reload schema';
