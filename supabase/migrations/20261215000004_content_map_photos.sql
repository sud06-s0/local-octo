-- supabase/migrations/20261215000004_content_map_photos.sql
-- Photos as proof in the Content Map: a proof item can point to a business photo (photo_id). Linked photos are used
-- first for that keyword's posts, videos, blog articles and service page. source 'photo' = linked by the app because
-- the photo's description shows the service. Safe to run more than once.
alter table public.content_map_items add column if not exists photo_id uuid references public.business_photos (id) on delete cascade;
alter table public.content_map_items drop constraint if exists content_map_items_source_check;
alter table public.content_map_items add constraint content_map_items_source_check
  check (source in ('manual', 'onboarding', 'review', 'call', 'whatsapp', 'profile', 'ai', 'photo'));
create unique index if not exists content_map_items_photo_idx on public.content_map_items (row_id, photo_id) where photo_id is not null;

notify pgrst, 'reload schema';
