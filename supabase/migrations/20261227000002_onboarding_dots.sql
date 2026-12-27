-- supabase/migrations/20261227000002_onboarding_dots.sql
-- Baseline audit in onboarding: clicking a heatmap dot shows who ranks there. A dot is looked up on Google only when it is
-- clicked, once, then served from here (onboarding function, action 'dot').
--   ids: the businesses the baseline saw at this dot, in order (saved with new baselines; empty for older ones)
-- Safe to run more than once.
create table if not exists public.onboarding_dots (
  business_id uuid not null references public.businesses (id) on delete cascade,
  keyword text not null,
  point_idx int not null,
  ids text[],
  results jsonb,
  created_at timestamptz not null default now(),
  primary key (business_id, keyword, point_idx)
);
alter table public.onboarding_dots enable row level security;
revoke all on public.onboarding_dots from public, anon, authenticated;

notify pgrst, 'reload schema';
