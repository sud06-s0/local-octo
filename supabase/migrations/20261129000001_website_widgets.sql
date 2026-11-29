-- supabase/migrations/20261129000001_website_widgets.sql
-- Website widgets: FAQ widget (questions kept here) and Reviews widget (from the synced Google reviews).
-- Styling for both is kept in businesses.widget_settings. The public widget reads through the widget-data Edge Function.
-- Safe to run more than once.
create table if not exists public.faqs (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  question text not null check (length(question) between 1 and 300),
  answer text not null check (length(answer) between 1 and 2000),
  position int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists faqs_business_idx on public.faqs (business_id, position, created_at);

alter table public.faqs enable row level security;
revoke all on public.faqs from public, anon;
grant select, insert, update, delete on public.faqs to authenticated;

drop policy if exists "faqs: members read" on public.faqs;
drop policy if exists "faqs: members write" on public.faqs;
create policy "faqs: members read" on public.faqs for select to authenticated using (public.is_member(business_id));
create policy "faqs: members write" on public.faqs for all to authenticated using (public.is_member(business_id)) with check (public.is_member(business_id));

alter table public.businesses add column if not exists widget_settings jsonb not null default '{}'::jsonb;
grant select (widget_settings), update (widget_settings) on public.businesses to authenticated;

notify pgrst, 'reload schema';
