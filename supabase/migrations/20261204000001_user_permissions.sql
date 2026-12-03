-- supabase/migrations/20261204000001_user_permissions.sql
-- Screen permissions for client logins (Settings → Users, agency only): { screen: 'edit' | 'view' | 'hide' }.
-- Written only by the client-login edge function; each user can read their own row so the app can show/hide screens.
-- No row = the default client access (dashboard, contacts, messaging, reviews, integrations).
create table if not exists public.user_permissions (
  user_id uuid primary key references auth.users (id) on delete cascade,
  permissions jsonb not null default '{}'::jsonb,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);

alter table public.user_permissions enable row level security;
drop policy if exists "permissions: read own" on public.user_permissions;
create policy "permissions: read own" on public.user_permissions for select to authenticated using (user_id = auth.uid());

revoke all on public.user_permissions from anon, authenticated;
grant select on public.user_permissions to authenticated;

notify pgrst, 'reload schema';
