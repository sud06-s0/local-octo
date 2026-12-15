-- supabase/migrations/20261215000006_logic.sql
-- Editable Rules & Logic (Automation → Content Rules / Logic). Agency only.
-- logic_settings 'global' = agency-wide changes; businesses.logic = one business's own changes.
-- Only changed keys are stored; everything else uses the defaults in supabase/functions/_shared/logicSchema.ts.

create table if not exists public.logic_settings (
  id text primary key default 'global',
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
insert into public.logic_settings (id) values ('global') on conflict (id) do nothing;
alter table public.logic_settings enable row level security;
create policy "logic: agency reads" on public.logic_settings for select to authenticated using (public.is_agency());
create policy "logic: agency edits" on public.logic_settings for update to authenticated using (public.is_agency()) with check (public.is_agency());

alter table public.businesses add column if not exists logic jsonb not null default '{}'::jsonb;

-- Only agency logins may change a business's logic (clients can edit other business settings)
create or replace function public.logic_agency_only() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.logic is distinct from old.logic and auth.uid() is not null and not public.is_agency() then
    raise exception 'Only the agency can change Rules & Logic';
  end if;
  return new;
end $$;
drop trigger if exists businesses_logic_agency_only on public.businesses;
create trigger businesses_logic_agency_only before update of logic on public.businesses for each row execute function public.logic_agency_only();

-- Signed-in users read / change it (businesses uses column-level grants; the trigger keeps changes agency-only)
grant select (logic), update (logic) on public.businesses to authenticated;
