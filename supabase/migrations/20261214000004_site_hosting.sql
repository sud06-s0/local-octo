-- supabase/migrations/20261214000004_site_hosting.sql
-- Hosting for sites made by the site builder (served by the Cloudflare Worker "localocto-sites" through the hosting
-- function). slug = preview address <slug>.localoctosites.com (hidden from Google). domain = the client's own domain
-- (e.g. www.theirbusiness.com), apex = the bare domain that redirects to it; both are Cloudflare for SaaS custom
-- hostnames (ids in cf_hostnames). Once the domain is active the site opens only there: the preview redirects to it.
-- Written only by the hosting function (service role); members can read. Safe to run more than once.
alter table public.business_sites add column if not exists slug text;
alter table public.business_sites add column if not exists published boolean not null default false;
alter table public.business_sites add column if not exists published_at timestamptz;
alter table public.business_sites add column if not exists domain text;
alter table public.business_sites add column if not exists apex text;
alter table public.business_sites add column if not exists cf_hostnames jsonb not null default '{}'::jsonb;
alter table public.business_sites add column if not exists domain_status text not null default 'none'
  check (domain_status in ('none', 'pending', 'active'));
alter table public.business_sites add column if not exists domain_checked_at timestamptz;

create unique index if not exists business_sites_slug_idx on public.business_sites (slug) where slug is not null;
create unique index if not exists business_sites_domain_idx on public.business_sites (domain) where domain is not null;
create unique index if not exists business_sites_apex_idx on public.business_sites (apex) where apex is not null;

notify pgrst, 'reload schema';
