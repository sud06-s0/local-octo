-- supabase/migrations/20261228000002_deadlines_pending.sql
-- Master dashboard: a deadline for a step (Growth), set in Master settings for all clients, and the list
-- "Pending from client", which starts empty and is filled by hand for each client. Safe to run again.
-- deadline = the day it must be done by: day of the month (1-31), of the two weeks (1-14), of the week (1 = Monday),
-- or, for a step that comes once, days after the client was added. Empty = no deadline.
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'ops_steps' and column_name = 'deadline') then
    alter table public.ops_steps add column deadline integer check (deadline between 1 and 365);
    -- First deadlines of Growth; change them in Master settings
    update public.ops_steps set deadline = 5 where key in ('gro_heatmap', 'gro_offer');
    update public.ops_steps set deadline = 7 where key in ('gro_map', 'gro_photos');
  end if;
end $$;

create table if not exists public.ops_pending (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  title text not null,
  due_on date,
  added_by text not null default '',
  done_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists ops_pending_business on public.ops_pending (business_id, done_at);
-- Only the ops function reads and writes it
alter table public.ops_pending enable row level security;
revoke all on public.ops_pending from anon, authenticated;
grant all on public.ops_pending to service_role;

select title, deadline from public.ops_steps where section = 'growth' and deleted_at is null order by position;
