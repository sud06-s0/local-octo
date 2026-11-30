-- supabase/migrations/20261201000001_business_videos.sql
-- Photo videos with voiceover. The video Edge Function picks photos and writes the script; the
-- video-render service on Google Cloud Run makes the MP4 and saves it to business-assets/<business_id>/videos/.
-- Posting to Google comes later. Safe to run more than once.

-- What the vision model saw in each photo (tags, caption, quality, people) and when it was last used in a video
alter table public.business_photos add column if not exists notes jsonb;
alter table public.business_photos add column if not exists last_used_at timestamptz;

create table if not exists public.business_videos (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  status text not null default 'draft' check (status in ('draft', 'rendering', 'ready', 'failed', 'approved', 'rejected', 'posted')),
  theme text not null default '',
  title text not null default '',
  description text not null default '',
  scenes jsonb not null default '[]'::jsonb, -- [{ photoId, url, text }]
  settings jsonb not null default '{}'::jsonb, -- video settings at the time it was made
  video_path text,
  video_url text,
  duration_sec numeric,
  error text,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists business_videos_business_idx on public.business_videos (business_id, created_at desc);

alter table public.business_videos enable row level security;
revoke all on public.business_videos from public, anon;
grant select, delete on public.business_videos to authenticated;
grant update (status, title, description, scenes, updated_at) on public.business_videos to authenticated;
drop policy if exists "videos: members read" on public.business_videos;
drop policy if exists "videos: members edit" on public.business_videos;
drop policy if exists "videos: members delete" on public.business_videos;
create policy "videos: members read" on public.business_videos for select to authenticated using (public.is_member(business_id));
create policy "videos: members edit" on public.business_videos for update to authenticated
  using (public.is_member(business_id))
  with check (public.is_member(business_id) and status in ('draft', 'ready', 'failed', 'approved', 'rejected'));
create policy "videos: members delete" on public.business_videos for delete to authenticated using (public.is_member(business_id));

-- Video preferences (format, voice, text, logo, approvals, where to publish)
alter table public.businesses add column if not exists video_settings jsonb not null default '{}'::jsonb;
grant select (video_settings), update (video_settings) on public.businesses to authenticated;

notify pgrst, 'reload schema';
