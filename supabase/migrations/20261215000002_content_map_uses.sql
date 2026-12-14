-- supabase/migrations/20261215000002_content_map_uses.sql
-- One row per piece of content written from the Content Map (post, faq, blog, video, reply, photo): which keyword row,
-- target area and angle, and which fact / proof it used. Drives the rotation (_shared/contentMap.ts) and lets reports
-- show content per keyword later. Written by the server only; members can read. Safe to run more than once.
create table if not exists public.content_map_uses (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  row_id uuid not null references public.content_map_rows (id) on delete cascade,
  kind text not null check (kind in ('post', 'faq', 'blog', 'video', 'reply', 'photo')),
  area text not null default '',
  angle text not null default '',
  fact_id uuid references public.content_map_items (id) on delete set null,
  proof_id uuid references public.content_map_items (id) on delete set null,
  ref_id text, -- the post / faq / blog / video / review id
  created_at timestamptz not null default now()
);
create index if not exists content_map_uses_business_idx on public.content_map_uses (business_id, created_at desc);
alter table public.content_map_uses enable row level security;
revoke all on public.content_map_uses from public, anon;
grant select on public.content_map_uses to authenticated;
drop policy if exists "cmap uses: members read" on public.content_map_uses;
create policy "cmap uses: members read" on public.content_map_uses for select to authenticated using (public.is_member(business_id));

notify pgrst, 'reload schema';
