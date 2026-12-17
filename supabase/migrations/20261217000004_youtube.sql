-- supabase/migrations/20261217000004_youtube.sql
-- YouTube: a business connects its channel (Videos → Video settings → YouTube); approved videos are uploaded there.
-- Safe to run more than once.

alter table public.social_connections drop constraint if exists social_connections_platform_check;
alter table public.social_connections add constraint social_connections_platform_check check (platform in ('meta', 'linkedin', 'youtube'));

alter table public.social_invites drop constraint if exists social_invites_platform_check;
alter table public.social_invites add constraint social_invites_platform_check check (platform in ('meta', 'linkedin', 'youtube'));

-- Upload result on each video: { ok, url, error, at }
alter table public.business_videos add column if not exists youtube jsonb;

notify pgrst, 'reload schema';
