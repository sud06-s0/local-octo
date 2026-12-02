-- supabase/migrations/20261203000001_business_profile.sql
-- Business page settings: target keywords, important cities, notes to train the AI, and the tracking area for audits.
-- { keywords: text[], cities: text[], notes: text, area: { lat, lng, areaKm, unit } }. Safe to run more than once.
alter table public.businesses add column if not exists profile_settings jsonb not null default '{}'::jsonb;
grant select (profile_settings), update (profile_settings) on public.businesses to authenticated;

notify pgrst, 'reload schema';
