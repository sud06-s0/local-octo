-- supabase/migrations/20261228000004_communication_deadlines.sql
-- Communication: every step gets a deadline to start with, Saturday (6) for the weekly ones and day 5 for the monthly ones.
-- Change them in Master settings. Run 20261228000002_deadlines_pending.sql before this one. Run this once.
update public.ops_steps set deadline = case repeat when 'week' then 6 else 5 end
where section = 'communication' and repeat in ('week', 'month') and deadline is null and deleted_at is null;
select grp, title, repeat, deadline from public.ops_steps where section = 'communication' and deleted_at is null order by position;
