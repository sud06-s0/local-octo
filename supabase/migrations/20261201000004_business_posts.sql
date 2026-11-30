-- supabase/migrations/20261201000004_business_posts.sql
-- Google Business Profile posts. The posts function writes them (text by Groq, photo from the library),
-- the app brands the photo (logo + call to action) and they are published by the posts function,
-- either right away ("Publish now") or when due (cron). Safe to run more than once.
create table if not exists public.business_posts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  status text not null default 'draft' check (status in ('draft', 'scheduled', 'publishing', 'published', 'failed', 'rejected')),
  kind text not null default 'photo' check (kind in ('photo', 'review')),
  summary text not null default '',
  cta_type text not null default 'LEARN_MORE',
  cta_url text not null default '',
  photo_id uuid references public.business_photos (id) on delete set null,
  image_url text not null default '',
  image_path text,
  brand_text text not null default '',
  needs_branding boolean not null default false,
  scheduled_for timestamptz,
  published_at timestamptz,
  gbp_post_name text,
  gbp_post_url text,
  error text,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists business_posts_business_idx on public.business_posts (business_id, scheduled_for desc);
create index if not exists business_posts_due_idx on public.business_posts (scheduled_for) where status = 'scheduled';

alter table public.business_posts enable row level security;
revoke all on public.business_posts from public, anon;
grant select, delete on public.business_posts to authenticated;
grant update (status, summary, cta_type, cta_url, image_url, image_path, needs_branding, scheduled_for, updated_at) on public.business_posts to authenticated;
drop policy if exists "posts: members read" on public.business_posts;
drop policy if exists "posts: members edit" on public.business_posts;
drop policy if exists "posts: members delete" on public.business_posts;
create policy "posts: members read" on public.business_posts for select to authenticated using (public.is_member(business_id));
create policy "posts: members edit" on public.business_posts for update to authenticated
  using (public.is_member(business_id) and status in ('draft', 'scheduled', 'failed', 'rejected'))
  with check (public.is_member(business_id) and status in ('draft', 'scheduled', 'failed', 'rejected'));
create policy "posts: members delete" on public.business_posts for delete to authenticated
  using (public.is_member(business_id) and status <> 'publishing');

notify pgrst, 'reload schema';
