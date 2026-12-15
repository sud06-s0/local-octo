-- supabase/migrations/20261215000008_social_invites.sql
-- Social invite links: the agency sends a link; the business owner opens it (no login), connects their own
-- Facebook / Instagram or LinkedIn, and picks the page. Valid 7 days, until used. Only the edge functions read it.
create table if not exists public.social_invites (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  platform text not null check (platform in ('meta', 'linkedin')),
  created_by uuid,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  used_at timestamptz
);
create index if not exists social_invites_business_idx on public.social_invites (business_id);
alter table public.social_invites enable row level security;
