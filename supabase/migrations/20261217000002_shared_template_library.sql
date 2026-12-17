-- supabase/migrations/20261217000002_shared_template_library.sql
-- The WhatsApp template library is shared by every business. Before this, each template belonged to the business it was
-- made in and was deleted with it (on delete cascade) — that is how the library went empty.
-- Now: a template doesn't need a business (templates pulled from WhatsApp have none) and deleting a business keeps them.
-- Safe to run more than once.

alter table public.whatsapp_templates alter column business_id drop not null;
alter table public.whatsapp_templates drop constraint if exists whatsapp_templates_business_id_fkey;
alter table public.whatsapp_templates
  add constraint whatsapp_templates_business_id_fkey
  foreign key (business_id) references public.businesses (id) on delete set null;

notify pgrst, 'reload schema';
