-- supabase/migrations/20261201000003_gbp_photos.sql
-- Photos imported from the business's Google Business Profile (source 'gbp'), remembered by their Google media id
-- so the same photo is never imported twice. Safe to run more than once.
alter table public.business_photos drop constraint if exists business_photos_source_check;
alter table public.business_photos add constraint business_photos_source_check check (source in ('app', 'link', 'gbp'));
alter table public.business_photos add column if not exists gbp_media_id text;
create unique index if not exists business_photos_gbp_media_idx on public.business_photos (business_id, gbp_media_id) where gbp_media_id is not null;

notify pgrst, 'reload schema';
