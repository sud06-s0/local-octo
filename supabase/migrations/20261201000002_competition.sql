-- supabase/migrations/20261201000002_competition.sql
-- Competition page: the competitor list worked out from the latest audit (avg keyword rank over every map dot,
-- plus Google details) is saved on the audit, so it is built once per audit.
-- competitor_snapshot keeps competitors' review counts from the previous audit for the Momentum section.
-- Safe to run more than once.
alter table public.business_audits add column if not exists competition jsonb;
alter table public.businesses add column if not exists competitor_snapshot jsonb;

notify pgrst, 'reload schema';
