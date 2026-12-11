-- supabase/migrations/20261212000001_profile_optimize.sql
-- Profile optimization page:
--  businesses.optimize: saved AI work for the page — suggested description, review flags, ignored replies
--  businesses.widget_seen: when each website widget (faq / reviews / gallery) was last loaded on a website
-- Safe to run more than once.

alter table public.businesses add column if not exists optimize jsonb not null default '{}'::jsonb;
alter table public.businesses add column if not exists widget_seen jsonb not null default '{}'::jsonb;

notify pgrst, 'reload schema';
