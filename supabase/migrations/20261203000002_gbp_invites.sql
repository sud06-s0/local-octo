-- supabase/migrations/20261203000002_gbp_invites.sql
-- Google invite links: an agency shares /invite/<id>; the business owner signs in with Google, picks their
-- Business Profile(s), and each one is added as a business in the agency's account, already connected.
-- Writes go through the gbp-invite / google-oauth edge functions. The Google token is never readable from the app.
create table if not exists public.gbp_invites (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null references auth.users (id) on delete cascade,
  label text not null default '',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 days',
  google_email text,
  google_connected_at timestamptz,
  refresh_token text,
  used_at timestamptz,
  business_ids uuid[] not null default '{}'
);
create index if not exists gbp_invites_created_by_idx on public.gbp_invites (created_by, created_at desc);

alter table public.gbp_invites enable row level security;
drop policy if exists "invites: creator reads" on public.gbp_invites;
create policy "invites: creator reads" on public.gbp_invites for select to authenticated using (created_by = auth.uid());

revoke all on public.gbp_invites from anon, authenticated;
grant select (id, created_by, label, created_at, expires_at, google_email, google_connected_at, used_at, business_ids) on public.gbp_invites to authenticated;

notify pgrst, 'reload schema';
