-- supabase/migrations/20261212000003_account_manager.sql
-- Automation → Account Manager: which emails go out for this business and to whom (businesses.account_manager).
-- The account-manager edge function (called daily by cron-job.org) sends them and records when each was last sent.
-- Safe to run more than once.

alter table public.businesses add column if not exists account_manager jsonb not null default '{}'::jsonb;

notify pgrst, 'reload schema';
