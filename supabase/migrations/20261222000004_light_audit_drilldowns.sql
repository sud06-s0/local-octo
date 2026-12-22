-- supabase/migrations/20261222000004_light_audit_drilldowns.sql
-- Competition Drilldown on the light audit (/light-audit/<token>): clicking a heatmap dot shows the top 20 there.
-- Each dot is looked up once (one Google Places search) by the audit-drill function, then served from here.
create table if not exists public.light_audit_drilldowns (
  audit_id uuid not null references public.light_audits (id) on delete cascade,
  keyword_idx int not null,
  point_idx int not null,
  results jsonb not null,
  created_at timestamptz not null default now(),
  primary key (audit_id, keyword_idx, point_idx)
);
alter table public.light_audit_drilldowns enable row level security;
revoke all on public.light_audit_drilldowns from public, anon, authenticated;
