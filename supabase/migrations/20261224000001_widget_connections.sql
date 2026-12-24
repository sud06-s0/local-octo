-- supabase/migrations/20261224000001_widget_connections.sql
-- Website widgets on the client's own website (FAQ, Reviews, Gallery, Blog): is each one connected?
--   page_url / check_*  : "Check now" and the daily check (planner) open the page and look for the widget code with
--                         this business's key (works on WordPress, plain HTML, Webflow, Shopify…)
--   loaded_*            : the widget itself reports when it loads on a page (widget.js → widget-data), which also
--                         covers Wix and React/Vercel sites where the code isn't in the page's HTML
create table if not exists public.widget_connections (
  business_id uuid not null references public.businesses (id) on delete cascade,
  widget text not null check (widget in ('faq', 'reviews', 'gallery', 'blog')),
  page_url text,
  check_status text,          -- found | wrong_key | not_found | unreachable
  check_detail text,
  checked_at timestamptz,
  found_at timestamptz,       -- last time the code was found on the page
  loaded_at timestamptz,      -- last time the widget loaded on a page
  loaded_url text,
  updated_at timestamptz not null default now(),
  primary key (business_id, widget)
);
alter table public.widget_connections enable row level security;
revoke all on public.widget_connections from public, anon, authenticated;
