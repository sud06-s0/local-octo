-- supabase/migrations/20261226000001_onboarding.sql
-- New 9-screen onboarding (Connect → Launch) for businesses whose onboarding isn't finished yet.
-- Businesses that are already onboarded get no row here and are not changed in any way.
--   onboardings         one row per business: the untouched Google copy, what was decided on every screen, the client's
--                       approval, the first heatmap. Read and written only by the onboarding function.
--   onboarding_changes  change log: every change sent to Google, old and new value, sent / live / rejected
--   onboarding_tasks    setup tasks for the account manager (Dashboard → My Tasks)
--   content_map_rows.page_status  'needed' = no website page yet: blogs about it wait. Existing rows stay 'live'.
-- Safe to run more than once.
create table if not exists public.onboardings (
  business_id uuid primary key references public.businesses (id) on delete cascade,
  manager_id uuid references auth.users (id) on delete set null,
  manager_name text not null default '',
  screen int not null default 0,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  original jsonb,               -- the Google profile as it was, never changed
  original_at timestamptz,
  data jsonb not null default '{}'::jsonb,
  share_token text unique,      -- the client's private approval link
  approval jsonb,               -- { by, at, how, approved[], rejected[] }
  approved_items jsonb,         -- exactly what the client saw and approved
  heatmap jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create or replace function public.keep_onboarding_original() returns trigger language plpgsql set search_path = '' as $$
begin
  if old.original is not null then
    new.original := old.original;
    new.original_at := old.original_at;
  end if;
  return new;
end $$;
drop trigger if exists keep_onboarding_original on public.onboardings;
create trigger keep_onboarding_original before update on public.onboardings for each row execute function public.keep_onboarding_original();

create table if not exists public.onboarding_changes (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  field text not null,
  label text not null,
  old_value text not null default '',
  new_value text not null default '',
  payload jsonb not null default '{}'::jsonb,
  position int not null default 0,
  status text not null default 'waiting' check (status in ('waiting', 'sent', 'live', 'rejected')),
  reason text not null default '',
  sent_at timestamptz,
  checked_at timestamptz,
  created_at timestamptz not null default now(),
  unique (business_id, field)
);
create index if not exists onboarding_changes_open_idx on public.onboarding_changes (status) where status in ('waiting', 'sent');

create table if not exists public.onboarding_tasks (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  key text not null,
  title text not null,
  detail text not null default '',
  link text not null default '/business',
  due_on date not null default current_date,
  done_at timestamptz,
  created_at timestamptz not null default now(),
  unique (business_id, key)
);

alter table public.onboardings enable row level security;
alter table public.onboarding_changes enable row level security;
alter table public.onboarding_tasks enable row level security;
revoke all on public.onboardings, public.onboarding_changes, public.onboarding_tasks from public, anon, authenticated;
grant select on public.onboarding_tasks to authenticated;
grant update (done_at) on public.onboarding_tasks to authenticated;
drop policy if exists "onboarding tasks: members read" on public.onboarding_tasks;
create policy "onboarding tasks: members read" on public.onboarding_tasks for select to authenticated using (public.is_member(business_id));
drop policy if exists "onboarding tasks: members tick" on public.onboarding_tasks;
create policy "onboarding tasks: members tick" on public.onboarding_tasks for update to authenticated using (public.is_member(business_id)) with check (public.is_member(business_id));

alter table public.content_map_rows add column if not exists page_status text not null default 'live' check (page_status in ('live', 'needed'));

-- Approved keywords are locked for 90 days (profile_settings.keywordsLockedUntil, set at launch). While locked, the app
-- can't change them; only the agency can unlock early (onboarding function → unlock).
create or replace function public.keep_locked_keywords() returns trigger language plpgsql set search_path = '' as $$
declare
  until timestamptz := nullif(old.profile_settings ->> 'keywordsLockedUntil', '')::timestamptz;
begin
  if current_user in ('authenticated', 'anon') and until is not null and until > now() then
    if (new.profile_settings -> 'keywords') is distinct from (old.profile_settings -> 'keywords') then
      raise exception 'Keywords are locked until %', to_char(until at time zone 'Asia/Kolkata', 'DD Mon YYYY');
    end if;
    new.profile_settings := jsonb_set(new.profile_settings, '{keywordsLockedUntil}', old.profile_settings -> 'keywordsLockedUntil');
  end if;
  return new;
end $$;
drop trigger if exists keep_locked_keywords on public.businesses;
create trigger keep_locked_keywords before update of profile_settings on public.businesses for each row execute function public.keep_locked_keywords();

notify pgrst, 'reload schema';
