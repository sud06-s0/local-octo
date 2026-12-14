-- supabase/migrations/20261214000005_site_enquiries.sql
-- Contact-form enquiries from hosted websites (localoctosites.com and client domains). The form posts to the Worker
-- (/__enquiry) → hosting function, which saves the enquiry here and emails it to business_sites.enquiry_emails
-- (set in Website & AI SEO → AI website → Enquiries). Members can read their business's enquiries. Safe to run more than once.
alter table public.business_sites add column if not exists enquiry_emails text[] not null default '{}';

create table if not exists public.site_enquiries (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  name text not null default '',
  phone text not null default '',
  email text not null default '',
  message text not null default '',
  page text not null default '',
  emailed_to text[] not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists site_enquiries_business_idx on public.site_enquiries (business_id, created_at desc);
alter table public.site_enquiries enable row level security;
revoke all on public.site_enquiries from public, anon;
grant select on public.site_enquiries to authenticated;
drop policy if exists "enquiries: members read" on public.site_enquiries;
create policy "enquiries: members read" on public.site_enquiries for select to authenticated using (public.is_member(business_id));

notify pgrst, 'reload schema';
