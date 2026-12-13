-- supabase/migrations/20261213000001_setup_pending.sql
-- New businesses start with onboarding pending: only Dashboard and the onboarding steps (/setup) open until it's finished.
-- Existing businesses are not changed.
alter table public.businesses alter column profile_settings set default '{"setupPending": true}'::jsonb;
