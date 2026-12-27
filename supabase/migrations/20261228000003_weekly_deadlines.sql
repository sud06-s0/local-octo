-- supabase/migrations/20261228000003_weekly_deadlines.sql
-- Weekly system check: every step gets a deadline, Saturday (6) to start with. Change them in Master settings.
-- Run 20261228000002_deadlines_pending.sql before this one. Run this once.
update public.ops_steps set deadline = 6 where section = 'weekly' and repeat = 'week' and deadline is null and deleted_at is null;
select title, deadline from public.ops_steps where section = 'weekly' and deleted_at is null order by position;
