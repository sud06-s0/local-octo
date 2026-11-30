-- supabase/migrations/20261130000002_post_settings.sql
-- Google post preferences for each business (image source, branding, call to actions, approvals, review posts).
-- Only the choices are saved here; scheduling and publishing come later. Safe to run more than once.
alter table public.businesses add column if not exists post_settings jsonb not null default '{}'::jsonb;
grant select (post_settings), update (post_settings) on public.businesses to authenticated;

notify pgrst, 'reload schema';
