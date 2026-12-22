-- supabase/migrations/20261222000002_light_audits.sql
-- Light audit (public page /light-audit, no login): a quick ranking check for any business found on Google, to show a
-- prospect where they rank. Not linked to a business in the app. Report kept with a share link (/light-audit/<token>).
-- light_audit_usage: per visitor (hashed IP) per day, to keep the public page from being overused.
create table if not exists public.light_audits (
  id uuid primary key default gen_random_uuid(),
  share_token text not null unique default encode(gen_random_bytes(12), 'hex'),
  place_id text not null,
  name text not null default '',
  keywords text[] not null default '{}',
  report jsonb not null,
  ip_hash text,
  created_at timestamptz not null default now()
);
create index if not exists light_audits_created_idx on public.light_audits (created_at desc);
create table if not exists public.light_audit_usage (
  ip_hash text not null,
  day date not null,
  searches int not null default 0,
  runs int not null default 0,
  primary key (ip_hash, day)
);
alter table public.light_audits enable row level security;
alter table public.light_audit_usage enable row level security;
revoke all on public.light_audits, public.light_audit_usage from public, anon, authenticated;
-- Keyword ideas with their monthly searches (DataForSEO) per category + city, kept 30 days so the same lookup isn't paid twice
create table if not exists public.light_keyword_cache (
  key text primary key,
  keywords jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.light_keyword_cache enable row level security;
revoke all on public.light_keyword_cache from public, anon, authenticated;
