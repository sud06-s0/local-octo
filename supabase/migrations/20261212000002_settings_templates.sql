-- supabase/migrations/20261212000002_settings_templates.sql
-- Settings templates (Suggested Settings → Save as Template / Apply template): one business's settings saved
-- under a name, to copy onto other businesses. Agency only. Safe to run more than once.

create table if not exists public.settings_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 80),
  settings jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);

alter table public.settings_templates enable row level security;
revoke all on public.settings_templates from public, anon;
grant select, insert, delete on public.settings_templates to authenticated;

drop policy if exists "settings templates: agency" on public.settings_templates;
create policy "settings templates: agency" on public.settings_templates
  for all to authenticated
  using (public.is_agency())
  with check (public.is_agency());

notify pgrst, 'reload schema';
