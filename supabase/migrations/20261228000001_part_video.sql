-- supabase/migrations/20261228000001_part_video.sql
-- Master dashboard: one demo video for each part (Onboarding, Activation…), shown on all of its steps.
-- A video already added to a step of the part is taken over. Safe to run again.
alter table public.ops_sections add column if not exists video text not null default '';
update public.ops_sections s
set video = x.video
from (select distinct on (section) section, video from public.ops_steps where video <> '' and deleted_at is null order by section, position) x
where x.section = s.key and s.video = '';
select title, case when video = '' then 'no video' else 'video added' end as demo from public.ops_sections order by position;
