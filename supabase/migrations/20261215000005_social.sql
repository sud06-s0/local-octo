-- supabase/migrations/20261215000005_social.sql
-- Social accounts per business (Facebook Page + its Instagram account through Meta, and LinkedIn),
-- and social posts written in the app and sent to those accounts.
-- Tokens live only in social_connections, which has no policies: only the edge functions (service role) read it.

create table if not exists public.social_connections (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  platform text not null check (platform in ('meta', 'linkedin')),
  account_name text not null default '',            -- the person who signed in
  user_token text,                                   -- Meta long-lived user token / LinkedIn access token
  user_token_expires_at timestamptz,
  refresh_token text,                                -- LinkedIn only, when LinkedIn gives one
  refresh_expires_at timestamptz,
  choices jsonb not null default '[]'::jsonb,        -- pages / profiles this login can post to (with page tokens)
  -- the one chosen
  page_id text,                                      -- Facebook Page id / LinkedIn author URN
  page_name text not null default '',
  page_token text,                                   -- Facebook Page token (LinkedIn uses user_token)
  ig_id text,                                        -- Instagram professional account linked to the Page
  ig_username text not null default '',
  picture text not null default '',
  connected_by uuid,
  connected_at timestamptz not null default now(),
  unique (business_id, platform)
);
alter table public.social_connections enable row level security;

create table if not exists public.social_posts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  text text not null default '',
  link text not null default '',                     -- added to Facebook and LinkedIn posts
  image_url text not null default '',
  image_path text,
  channels text[] not null default '{}',             -- facebook, instagram, linkedin
  status text not null default 'draft' check (status in ('draft', 'scheduled', 'publishing', 'published', 'partial', 'failed')),
  scheduled_for timestamptz,
  published_at timestamptz,
  results jsonb not null default '{}'::jsonb,        -- { facebook: { ok, url, error, at }, ... }
  source_post_id uuid references public.business_posts(id) on delete set null, -- copy of a Google post
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists social_posts_business_idx on public.social_posts (business_id, created_at desc);
create index if not exists social_posts_due_idx on public.social_posts (status, scheduled_for);
alter table public.social_posts enable row level security;
create policy "social posts: members read" on public.social_posts for select to authenticated using (public.is_member(business_id));
create policy "social posts: members add" on public.social_posts for insert to authenticated with check (public.is_member(business_id));
create policy "social posts: members edit" on public.social_posts for update to authenticated using (public.is_member(business_id)) with check (public.is_member(business_id));
create policy "social posts: members delete" on public.social_posts for delete to authenticated using (public.is_member(business_id));
