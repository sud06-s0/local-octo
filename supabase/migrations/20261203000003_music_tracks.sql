-- supabase/migrations/20261203000003_music_tracks.sql
-- Background music library for videos (agency-wide). Files live on Cloudflare R2 under music/.
-- Uploads and deletes go through the storage edge function; agencies can read the list.
create table if not exists public.music_tracks (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  path text not null,
  url text not null,
  duration_sec numeric,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.music_tracks enable row level security;
drop policy if exists "music: agency reads" on public.music_tracks;
create policy "music: agency reads" on public.music_tracks for select to authenticated using (public.is_agency());

revoke all on public.music_tracks from anon, authenticated;
grant select on public.music_tracks to authenticated;

notify pgrst, 'reload schema';
