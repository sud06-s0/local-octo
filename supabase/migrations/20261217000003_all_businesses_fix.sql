-- supabase/migrations/20261217000003_all_businesses_fix.sql
-- Settings → Users → "All businesses" = every business in the app, now and every one added later.
-- Each new business is given to those client logins the moment it is created. Safe to run more than once.

-- Old rule (only through shared businesses) removed
drop trigger if exists business_members_all_clients on public.business_members;
drop function if exists public.add_all_business_clients();

-- New business → every "All businesses" client login gets it
create or replace function public.all_business_clients_on_new() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into business_members (business_id, user_id, role)
  select new.id, up.user_id, 'member'::public.member_role
  from user_permissions up
  join profiles c on c.id = up.user_id and c.account_type = 'client' and not c.is_platform_admin
  where up.all_businesses
  on conflict (business_id, user_id) do nothing;
  return new;
end $$;
drop trigger if exists businesses_all_clients on public.businesses;
create trigger businesses_all_clients after insert on public.businesses
  for each row execute function public.all_business_clients_on_new();

-- Now: every business for every "All businesses" client login
insert into business_members (business_id, user_id, role)
select b.id, up.user_id, 'member'::public.member_role
from user_permissions up
join profiles c on c.id = up.user_id and c.account_type = 'client' and not c.is_platform_admin
cross join businesses b
where up.all_businesses
on conflict (business_id, user_id) do nothing;

notify pgrst, 'reload schema';
