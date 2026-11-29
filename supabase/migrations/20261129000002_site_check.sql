-- supabase/migrations/20261129000002_site_check.sql
-- Latest standalone Website & AI SEO check (Website page). Written only by the audit Edge Function.
-- Safe to run more than once.
alter table public.businesses add column if not exists site_check jsonb;
grant select (site_check) on public.businesses to authenticated;
notify pgrst, 'reload schema';
