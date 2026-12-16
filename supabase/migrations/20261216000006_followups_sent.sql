-- supabase/migrations/20261216000006_followups_sent.sql
-- Requests keeps counting every message sent; follow-ups in the current round are counted separately
-- (a first message sent again starts a new round of follow-ups). Safe to run more than once.

alter table public.contacts add column if not exists followups_sent int not null default 0;

-- Existing contacts: follow-ups so far = messages after their first one
update public.contacts set followups_sent = greatest(requests_sent - 1, 0) where followups_sent = 0 and requests_sent > 1;

grant select (followups_sent) on public.contacts to authenticated;
notify pgrst, 'reload schema';
