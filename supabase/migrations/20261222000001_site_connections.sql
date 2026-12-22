-- supabase/migrations/20261222000001_site_connections.sql
-- Website connection (own website): the Local Octo WordPress plugin or localocto.php on an HTML site keeps the site up to
-- date — blog articles as real pages, FAQ / reviews / gallery sections — with no login to the site after the first setup.
-- One row per business. key = secret the site uses to pull (site-sync function); enabled = the app is sending updates
-- (Stop / Resume in Website & AI SEO); endpoint = the site's own address the app calls each hour to start a sync.
-- Deleting the business deletes the row, so the site stops getting updates (its content stays as it is).
create table if not exists public.site_connections (
  business_id uuid primary key references public.businesses (id) on delete cascade,
  key text not null unique,
  kind text not null default 'wordpress' check (kind in ('wordpress', 'html')),
  enabled boolean not null default true,
  site_url text,
  endpoint text,
  version text,
  last_sync_at timestamptz,
  last_result jsonb not null default '{}',
  last_ping_at timestamptz,
  last_ping_error text,
  created_at timestamptz not null default now()
);
alter table public.site_connections enable row level security;
revoke all on public.site_connections from public, anon, authenticated;
