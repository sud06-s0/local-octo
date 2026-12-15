-- supabase/migrations/20261215000010_maps_scan_cache.sql
-- Local Maps difficulty: 3×3 Maps scans (top 20 at each of 9 points) saved by keyword + city + grid centre, so
-- another business in the same area within the cache window (Logic → Keyword research, default 7 days) reuses it.
-- Edge functions only (service role): RLS on, no policies.
create table if not exists public.maps_scan_cache (
  key text primary key,
  keyword text not null,
  city text not null default '',
  lat double precision not null,
  lng double precision not null,
  radius_km double precision not null,
  points jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.maps_scan_cache enable row level security;
create index if not exists maps_scan_cache_created on public.maps_scan_cache (created_at);
