-- supabase/migrations/20261217000005_business_clips.sql
-- Videos uploaded on the photo upload page (give-review.com/upload/<name>): MP4 / MOV, up to 25 MB and 30 seconds
-- (Google's limit for profile videos). Kept apart from business_photos so posts and auto-videos only ever use photos.
-- Optimize = AI description (from a frame of the video) + SEO file name, then uploaded to the Google Business Profile.
-- Safe to run more than once.

create table if not exists public.business_clips (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  path text not null,                 -- the uploaded file
  url text not null,
  thumb_path text,                    -- a frame of the video (JPEG), made in the browser
  thumb_url text,
  size_bytes bigint,
  duration_sec numeric,
  width int,
  height int,
  source text not null default 'link',
  seo_description text,
  seo_filename text,
  seo_path text,                      -- the copy under the SEO file name (this one goes to Google)
  seo_url text,
  optimized_at timestamptz,
  gbp_media_name text,                -- Google's media name once uploaded
  gbp_uploaded_at timestamptz,
  seo_error text,
  created_at timestamptz not null default now()
);
create index if not exists business_clips_business_idx on public.business_clips (business_id, created_at desc);
alter table public.business_clips enable row level security;
drop policy if exists "clips: members read" on public.business_clips;
create policy "clips: members read" on public.business_clips for select to authenticated using (public.is_member(business_id));

notify pgrst, 'reload schema';
