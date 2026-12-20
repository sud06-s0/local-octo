-- supabase/migrations/20261220000001_cron_runs.sql
-- Automation health: every scheduled run (cron-job.org → edge functions) is recorded here, so the agency
-- page "Automation health" can show whether each job runs on time and finishes. Kept 7 days.
-- Only the edge functions (service role) read and write it.
create table if not exists public.cron_runs (
  id uuid primary key default gen_random_uuid(),
  job text not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  ok boolean,
  result jsonb not null default '{}',
  error text
);
create index if not exists cron_runs_job_started_idx on public.cron_runs (job, started_at desc);
alter table public.cron_runs enable row level security;
revoke all on public.cron_runs from public, anon, authenticated;
