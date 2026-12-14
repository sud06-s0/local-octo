-- supabase/migrations/20261215000001_content_map.sql
-- Content Map (Business → Content Map): one row per target keyword (5–8 per business), each tied to a Google category,
-- a Google service, a website page, target areas and a call to action. Facts, customer questions and proof hang off
-- each row (content_map_items, kind = fact | question | proof) and are what make generated content specific and true.
-- Drafted by the content-map function from the chosen keywords, the Google profile and reviews; edited in the app.
-- last_used_at on items and content_count on rows are for the content rotation. Safe to run more than once.
create table if not exists public.content_map_rows (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  keyword text not null check (length(keyword) between 1 and 120),
  category text not null default '',
  gbp_service text not null default '',
  page_url text not null default '',
  target_areas text[] not null default '{}',
  priority text not null default 'normal' check (priority in ('high', 'normal')),
  cta_label text not null default '',
  cta_url text not null default '',
  position int not null default 0,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists content_map_rows_business_idx on public.content_map_rows (business_id, position);

create table if not exists public.content_map_items (
  id uuid primary key default gen_random_uuid(),
  row_id uuid not null references public.content_map_rows (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  kind text not null check (kind in ('fact', 'question', 'proof')),
  text text not null check (length(text) between 1 and 1000),
  answer text not null default '' check (length(answer) <= 2000), -- questions: the business's answer (used for FAQs)
  source text not null default 'manual' check (source in ('manual', 'onboarding', 'review', 'call', 'whatsapp', 'profile', 'ai')),
  review_id uuid references public.reviews (id) on delete set null, -- proof taken from a review
  last_used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists content_map_items_row_idx on public.content_map_items (row_id, kind);

alter table public.content_map_rows enable row level security;
alter table public.content_map_items enable row level security;
revoke all on public.content_map_rows, public.content_map_items from public, anon;
grant select, insert, update, delete on public.content_map_rows, public.content_map_items to authenticated;

drop policy if exists "cmap rows: members" on public.content_map_rows;
drop policy if exists "cmap items: members" on public.content_map_items;
create policy "cmap rows: members" on public.content_map_rows for all to authenticated
  using (public.is_member(business_id)) with check (public.is_member(business_id));
create policy "cmap items: members" on public.content_map_items for all to authenticated
  using (public.is_member(business_id)) with check (public.is_member(business_id));

notify pgrst, 'reload schema';
