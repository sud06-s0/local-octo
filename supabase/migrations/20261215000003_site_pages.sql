-- supabase/migrations/20261215000003_site_pages.sql
-- Service pages on hosted websites: one per Content Map row (keyword), at /<slug> on the site. content = the page's
-- written sections (title, meta description, H1, intro, what it is, who it's for, how it works…), written by the
-- hosting function from the row's service, areas, facts, answered questions and proof. FAQs, reviews, photos and the
-- contact form are added live from the map when the page is served. Written by the server; members can read.
-- Safe to run more than once.
create table if not exists public.site_pages (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  row_id uuid not null unique references public.content_map_rows (id) on delete cascade,
  slug text not null check (slug ~ '^[a-z0-9-]{1,80}$'),
  content jsonb not null,
  built_at timestamptz not null default now()
);
create unique index if not exists site_pages_slug_idx on public.site_pages (business_id, slug);
alter table public.site_pages enable row level security;
revoke all on public.site_pages from public, anon;
grant select on public.site_pages to authenticated;
drop policy if exists "site pages: members read" on public.site_pages;
create policy "site pages: members read" on public.site_pages for select to authenticated using (public.is_member(business_id));

notify pgrst, 'reload schema';
