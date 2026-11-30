-- supabase/migrations/20261201000006_business_sites.sql
-- Websites made by the site builder: one per business. content = the page content (see src/lib/site/types.ts),
-- built from the Google Business Profile by the site function and edited in the app. Hosting comes later.
-- Safe to run more than once.
create table if not exists public.business_sites (
  business_id uuid primary key references public.businesses (id) on delete cascade,
  template text not null default 'warm',
  content jsonb not null,
  built_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.business_sites enable row level security;
revoke all on public.business_sites from public, anon;
grant select on public.business_sites to authenticated;
grant update (template, content, updated_at) on public.business_sites to authenticated;
drop policy if exists "sites: members read" on public.business_sites;
drop policy if exists "sites: members edit" on public.business_sites;
create policy "sites: members read" on public.business_sites for select to authenticated using (public.is_member(business_id));
create policy "sites: members edit" on public.business_sites for update to authenticated using (public.is_member(business_id)) with check (public.is_member(business_id));

notify pgrst, 'reload schema';
