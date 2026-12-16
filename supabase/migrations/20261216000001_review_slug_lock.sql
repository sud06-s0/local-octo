-- supabase/migrations/20261216000001_review_slug_lock.sql
-- The review link name is fixed once it's set in Settings → Link: review_slug_locked = true, and after that the
-- name can't be changed or unlocked from the app (links, QR codes and the photo upload link stay the same for good).
-- Only the service role (SQL editor / edge functions) can still change it, e.g. to correct a mistake.
alter table public.businesses add column if not exists review_slug_locked boolean not null default false;
grant select (review_slug_locked), update (review_slug_locked) on public.businesses to authenticated;

create or replace function public.review_slug_fixed() returns trigger language plpgsql as $$
begin
  -- service role / SQL editor: allowed
  if auth.uid() is null then return new; end if;
  if old.review_slug_locked and (new.review_slug is distinct from old.review_slug or not new.review_slug_locked) then
    raise exception 'The review link is fixed and can''t be changed';
  end if;
  return new;
end $$;
drop trigger if exists businesses_review_slug_fixed on public.businesses;
create trigger businesses_review_slug_fixed before update of review_slug, review_slug_locked on public.businesses
  for each row execute function public.review_slug_fixed();
