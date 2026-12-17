-- supabase/migrations/20261217000003_all_businesses_fix.sql
-- Settings → Users → "All businesses" didn't reach businesses added later when the business was added by a login that
-- isn't in any business with that client yet (e.g. a platform admin, or before the earlier trigger existed).
-- Now: when an agency login (or platform admin) joins a business, every "All businesses" client login of that agency
-- gets it — the agency = the agency logins sharing a business with the client and with the login that joined.
-- (Clients of other agencies never get it.)
-- Also adds every business that was missed so far. Safe to run more than once.

create or replace function public.add_all_business_clients() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from profiles p where p.id = new.user_id and (p.account_type = 'agency' or p.is_platform_admin)) then
    return new; -- not an agency login
  end if;
  insert into business_members (business_id, user_id, role)
  select distinct new.business_id, up.user_id, 'member'::public.member_role
  from user_permissions up
  join profiles c on c.id = up.user_id and c.account_type = 'client' and not c.is_platform_admin
  where up.all_businesses
    and (
      exists (
        -- the client shares a business with any agency login that is in this agency (this login, or one it works with)
        select 1 from business_members m
        join business_members a on a.business_id = m.business_id and a.user_id <> m.user_id
        join profiles ap on ap.id = a.user_id and (ap.account_type = 'agency' or ap.is_platform_admin)
        join business_members a2 on a2.user_id = a.user_id
        join business_members n on n.business_id = a2.business_id and n.user_id = new.user_id
        where m.user_id = up.user_id
      )
    )
  on conflict (business_id, user_id) do nothing;
  return new;
end $$;
drop trigger if exists business_members_all_clients on public.business_members;
create trigger business_members_all_clients after insert on public.business_members
  for each row execute function public.add_all_business_clients();

-- Catch up: every business with an agency login gets the "All businesses" clients of that agency
insert into business_members (business_id, user_id, role)
select distinct ab.business_id, up.user_id, 'member'::public.member_role
from user_permissions up
join profiles c on c.id = up.user_id and c.account_type = 'client' and not c.is_platform_admin
join business_members cm on cm.user_id = up.user_id
join business_members ag on ag.business_id = cm.business_id
join profiles ap on ap.id = ag.user_id and (ap.account_type = 'agency' or ap.is_platform_admin)
join business_members ab on ab.user_id = ag.user_id
where up.all_businesses
on conflict (business_id, user_id) do nothing;

notify pgrst, 'reload schema';
