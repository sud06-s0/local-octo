-- supabase/migrations/20261228000005_light_audit_list.sql
-- Settings → Audit: the agency sees every light audit that was run on /light-audit. Read only, and never the visitor's
-- hashed IP. Safe to run more than once.
revoke all on public.light_audits from public, anon, authenticated;
grant select (id, share_token, place_id, name, keywords, report, created_at) on public.light_audits to authenticated;
drop policy if exists "light audits: agency reads" on public.light_audits;
create policy "light audits: agency reads" on public.light_audits for select to authenticated using ((select public.is_agency()));
notify pgrst, 'reload schema';
