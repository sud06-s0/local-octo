-- supabase/migrations/20261130000001_business_photos.sql
-- Photos for each business (later used for Google Business Profile posts). Files live in the public
-- business-assets bucket under <business_id>/photos/. Uploaded from the app (drag & drop) or from the
-- password-protected upload link (/upload/<public_key>, through the photo-upload Edge Function).
-- Safe to run more than once.
create table if not exists public.business_photos (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  path text not null,
  url text not null,
  width int,
  height int,
  size_bytes int,
  source text not null default 'app' check (source in ('app', 'link')),
  status text not null default 'new' check (status in ('new', 'posted')),
  created_at timestamptz not null default now()
);
create index if not exists business_photos_business_idx on public.business_photos (business_id, created_at desc);

alter table public.business_photos enable row level security;
revoke all on public.business_photos from public, anon;
grant select, insert, delete on public.business_photos to authenticated;
drop policy if exists "photos: members read" on public.business_photos;
drop policy if exists "photos: members add" on public.business_photos;
drop policy if exists "photos: members delete" on public.business_photos;
create policy "photos: members read" on public.business_photos for select to authenticated using (public.is_member(business_id));
create policy "photos: members add" on public.business_photos for insert to authenticated with check (public.is_member(business_id) and source = 'app');
create policy "photos: members delete" on public.business_photos for delete to authenticated using (public.is_member(business_id));

-- Password for the public upload link (shown to the business's own logins only)
alter table public.businesses add column if not exists upload_password text not null default '';
grant select (upload_password), update (upload_password) on public.businesses to authenticated;

notify pgrst, 'reload schema';
