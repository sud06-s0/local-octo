-- supabase/migrations/20261227000001_live_websites.sql
-- Local Octo websites update by themselves (hosting → live-sync, every hour):
--   business_sites.live / live_synced_at: what was put on the website by itself, and when it last ran
--   content_map_rows.keywords: every keyword of the service (keyword = the main one); each blog uses all of them
-- Fills the keywords of clients onboarded before today from their Content map screen. Safe to run more than once.
alter table public.business_sites add column if not exists live jsonb not null default '{}'::jsonb;
alter table public.business_sites add column if not exists live_synced_at timestamptz;
alter table public.content_map_rows add column if not exists keywords text[] not null default '{}';

do $$
begin
  if to_regclass('public.onboardings') is not null then
    update public.content_map_rows r
    set keywords = g.kws
    from (
      select o.business_id, x.value ->> 'service' as service, array(
        select k from jsonb_array_elements_text(x.value -> 'keywords') k
        where not coalesce(o.approval -> 'rejected', '[]'::jsonb) ? ('kw:' || k) -- not the ones the client said no to
      ) as kws
      from public.onboardings o, jsonb_array_elements(case when jsonb_typeof(o.data #> '{map,groups}') = 'array' then o.data #> '{map,groups}' else '[]'::jsonb end) x
      where o.finished_at is not null and jsonb_typeof(x.value -> 'keywords') = 'array'
    ) g
    where g.business_id = r.business_id and lower(g.service) = lower(r.gbp_service) and r.keywords = '{}' and r.keyword = any (g.kws);
  end if;
end $$;

notify pgrst, 'reload schema';
