-- supabase/migrations/20261214000002_photo_upload_time.sql
-- When each photo went up to the Google Business Profile. Automatic image uploads now go out on a steady schedule
-- (image_seo.perWeek, default 2 a week) instead of all at once, and the Calendar shows past and planned uploads.
-- Safe to run more than once.
alter table public.business_photos add column if not exists gbp_uploaded_at timestamptz;
-- Photos already uploaded: use the time they were optimized (that's when they were uploaded until now)
update public.business_photos set gbp_uploaded_at = optimized_at where gbp_uploaded_media is not null and gbp_uploaded_at is null;
create index if not exists business_photos_gbp_uploaded_idx on public.business_photos (business_id, gbp_uploaded_at desc);

notify pgrst, 'reload schema';
