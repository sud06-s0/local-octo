-- supabase/migrations/20261216000002_all_businesses.sql
-- Settings → Users → "All businesses": the client login gets every business of the agency now, and every business
-- added later. user_permissions.all_businesses marks it; when an agency user is added to a new business (that's how a
-- business is created or connected), these client logins are added to it too, with their saved permissions.
alter table public.user_permissions add column if not exists all_businesses boolean not null default false;

create or replace function public.add_all_business_clients() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- Only when an agency login joins a business
  if not exists (select 1 from profiles p where p.id = new.user_id and (p.account_type = 'agency' or p.is_platform_admin)) then
    return new;
  end if;
  -- "All businesses" client logins that already share a business with this agency login
  insert into business_members (business_id, user_id, role)
  select distinct new.business_id, up.user_id, 'member'
  from user_permissions up
  join profiles c on c.id = up.user_id and c.account_type = 'client' and not c.is_platform_admin
  where up.all_businesses
    and exists (
      select 1 from business_members a
      join business_members m on m.business_id = a.business_id
      where a.user_id = new.user_id and m.user_id = up.user_id and a.business_id <> new.business_id
    )
  on conflict (business_id, user_id) do nothing;
  return new;
end $$;
drop trigger if exists business_members_all_clients on public.business_members;
create trigger business_members_all_clients after insert on public.business_members
  for each row execute function public.add_all_business_clients();
