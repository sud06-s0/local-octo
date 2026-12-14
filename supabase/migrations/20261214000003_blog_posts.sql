-- supabase/migrations/20261214000003_blog_posts.sql
-- Blog articles for the website Blog widget (public/widget.js, data-localocto="blog").
-- Written by AI from the business's chosen keywords and Google profile: automatically on the 10th and 25th
-- (businesses.widget_settings.autoBlog, planner function) or with "Write one now". Editable in Website & AI SEO → Blog.
-- body: plain text — paragraphs separated by a blank line, "## " subheadings, "- " bullet lines.
-- Safe to run more than once.
create table if not exists public.blog_posts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  slug text not null check (slug ~ '^[a-z0-9-]{1,90}$'),
  title text not null check (length(title) between 1 and 160),
  meta_description text not null default '' check (length(meta_description) <= 300),
  excerpt text not null default '' check (length(excerpt) <= 500),
  body text not null check (length(body) between 1 and 20000),
  keyword text not null default '',
  image_url text,
  auto boolean not null default false,
  published_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create unique index if not exists blog_posts_slug_idx on public.blog_posts (business_id, slug);
create index if not exists blog_posts_business_idx on public.blog_posts (business_id, published_at desc);

alter table public.blog_posts enable row level security;
revoke all on public.blog_posts from public, anon;
grant select, update, delete on public.blog_posts to authenticated;

drop policy if exists "blog: members read" on public.blog_posts;
drop policy if exists "blog: members edit" on public.blog_posts;
drop policy if exists "blog: members delete" on public.blog_posts;
create policy "blog: members read" on public.blog_posts for select to authenticated using (public.is_member(business_id));
create policy "blog: members edit" on public.blog_posts for update to authenticated using (public.is_member(business_id)) with check (public.is_member(business_id));
create policy "blog: members delete" on public.blog_posts for delete to authenticated using (public.is_member(business_id));

notify pgrst, 'reload schema';
