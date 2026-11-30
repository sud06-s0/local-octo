-- supabase/migrations/20261201000005_image_seo.sql
-- Image SEO: each library photo can get an AI description, an SEO file name, a geotag (EXIF GPS) and be
-- uploaded to the Google Business Profile with that description. Settings in businesses.image_seo
-- ({ auto, uploadToGoogle }). Safe to run more than once.
alter table public.business_photos add column if not exists seo_description text;
alter table public.business_photos add column if not exists seo_filename text;
alter table public.business_photos add column if not exists seo_path text;
alter table public.business_photos add column if not exists seo_url text;
alter table public.business_photos add column if not exists geo_lat double precision;
alter table public.business_photos add column if not exists geo_lng double precision;
alter table public.business_photos add column if not exists optimized_at timestamptz;
alter table public.business_photos add column if not exists gbp_uploaded_media text;
alter table public.business_photos add column if not exists seo_error text;

alter table public.businesses add column if not exists image_seo jsonb not null default '{}'::jsonb;
grant select (image_seo), update (image_seo) on public.businesses to authenticated;

notify pgrst, 'reload schema';
