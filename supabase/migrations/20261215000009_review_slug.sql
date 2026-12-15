-- supabase/migrations/20261215000009_review_slug.sql
-- Review links with the business name: give-review.com/<review_slug> (shared link / QR) and
-- give-review.com/<review_slug>/<contact code> (one customer, for click tracking). Lowercase letters, digits and
-- hyphens or underscores, any length up to 60, unique. Safe to run again. Filled from the business name now; editable in Business details.
alter table public.businesses add column if not exists review_slug text;
alter table public.businesses drop constraint if exists businesses_review_slug_format;
alter table public.businesses add constraint businesses_review_slug_format check (
  review_slug is null or (
    review_slug ~ '^[a-z0-9_-]{1,60}$'
    and review_slug not in ('r', 'review', 'upload', 'connect', 'invite', 'login', 'assets', 'audit-report', 'social', 'google', 'api', 'app', 'admin', 'dashboard', 'settings')
  )
);
create unique index if not exists businesses_review_slug_key on public.businesses (review_slug) where review_slug is not null;

-- Fill from the name (e.g. "Sir MV PU College" → sir-mv-pu-college); a second business with the same name gets -2, -3…
with base as (
  select id,
    coalesce(nullif(trim(both '-' from left(regexp_replace(lower(name), '[^a-z0-9_]+', '-', 'g'), 56)), ''), 'business') as s,
    created_at
  from public.businesses
  where review_slug is null
),
numbered as (
  select id, s, row_number() over (partition by s order by created_at) as n from base
)
update public.businesses b
set review_slug = case when n.n = 1 and n.s not in ('r', 'review', 'upload', 'connect', 'invite', 'login', 'assets', 'audit-report', 'social', 'google', 'api', 'app', 'admin', 'dashboard', 'settings') then n.s else n.s || '-' || n.n end
from numbered n
where b.id = n.id
  and not exists (select 1 from public.businesses x where x.review_slug = case when n.n = 1 then n.s else n.s || '-' || n.n end);

-- New businesses get one from their name too
create or replace function public.fill_review_slug() returns trigger language plpgsql as $$
declare
  base text := coalesce(nullif(trim(both '-' from left(regexp_replace(lower(coalesce(new.name, '')), '[^a-z0-9_]+', '-', 'g'), 56)), ''), 'business');
  cand text;
  i int := 1;
begin
  if new.review_slug is not null then return new; end if;
  cand := base;
  while cand in ('r', 'review', 'upload', 'connect', 'invite', 'login', 'assets', 'audit-report', 'social', 'google', 'api', 'app', 'admin', 'dashboard', 'settings')
        or exists (select 1 from public.businesses where review_slug = cand) loop
    i := i + 1;
    cand := base || '-' || i;
  end loop;
  new.review_slug := cand;
  return new;
end $$;
drop trigger if exists businesses_fill_review_slug on public.businesses;
create trigger businesses_fill_review_slug before insert on public.businesses for each row execute function public.fill_review_slug();

-- Signed-in users read / change it (businesses uses column-level grants)
grant select (review_slug), update (review_slug) on public.businesses to authenticated;
