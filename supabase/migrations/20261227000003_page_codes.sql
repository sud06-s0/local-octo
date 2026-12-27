-- supabase/migrations/20261227000003_page_codes.sql
-- Page codes for clients' own websites (About, Services, each service, Service areas, Contact, Privacy policy …):
-- their "is it connected?" rows are widget = 'page:<path>'. Safe to run more than once.
alter table public.widget_connections drop constraint if exists widget_connections_widget_check;
alter table public.widget_connections add constraint widget_connections_widget_check
  check (widget in ('faq', 'reviews', 'gallery', 'blog') or widget ~ '^page:[a-z0-9][a-z0-9/-]{0,90}$');

notify pgrst, 'reload schema';
